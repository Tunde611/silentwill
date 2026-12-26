// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {
    FHE,
    euint64,
    euint32,
    euint16,
    ebool,
    externalEuint64,
    externalEuint16
} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaMultiChainConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {IERC7984} from "./IERC7984.sol";

/**
 * @title SilentWillVault
 * @notice Confidential Programmable Trusts & Emergency Recovery powered by Zama FHEVM
 *         and ERC-7984 confidential stablecoins on BNB Chain.
 *
 * Key privacy & security properties:
 *  1. Fixed 4 distinct non-zero beneficiary slots so recipient count never leaks.
 *  2. Branchless euint32-widened bps validation (each <= 10_000, sum == 10_000) with
 *     zero async Gateway decryption callbacks. Invalid edits silently no-op.
 *  3. Unified syncTrust() handles routine heartbeat check-ins, live vetoes of a
 *     pending trigger (incrementing triggerEpoch), and silent disinheritance
 *     (e.g., 30% -> 0%) with identical 4-slot ciphertext writes and event shape.
 *  4. Exact dust-free conservation: slots 1..3 compute floor division by 10_000;
 *     slot 0 receives the residuary (principal - sum(slots 1..3)).
 *  5. Zero-masked pull-claims: every slot executes a real ERC-7984
 *     confidentialTransfer even when its encrypted payout equals 0.
 *  6. Strict ACL isolation: each beneficiary decrypts only their own share and
 *     claimed receipt; optional selective auditor grants never leak sibling cuts.
 */
contract SilentWillVault is ZamaMultiChainConfig {
    uint256 public constant MAX_SLOTS = 4;
    uint256 public constant MAX_GUARDIANS = 3;
    uint16 public constant TOTAL_BPS = 10_000;

    enum PresetType {
        FamilyWillRecovery,
        TeamBonusVesting,
        DiscreetSyndicateSplit
    }

    enum VaultState {
        Active,
        TriggerPending,
        Activated,
        Cancelled
    }

    struct Vault {
        address grantor;
        address auditor;
        PresetType presetType;
        VaultState state;
        uint64 createdAt;
        uint64 lastHeartbeat;
        uint64 unlockTime;
        uint64 inactivityPeriod;
        uint64 vetoWindow;
        uint64 triggerInitiatedAt;
        uint8 guardianThreshold;
        uint8 guardianCount;
        uint8 triggerApprovals;
        uint32 triggerEpoch;
        uint32 syncCount;
        address[MAX_SLOTS] beneficiaries;
        address[MAX_GUARDIANS] guardians;
        bool[MAX_SLOTS] claimed;
        euint64 principal;
        euint16[MAX_SLOTS] weightsBps;
        euint64[MAX_SLOTS] finalShares;
        euint64[MAX_SLOTS] claimedReceipts;
    }

    IERC7984 public immutable token;
    uint256 public nextVaultId = 1;

    mapping(uint256 => Vault) private _vaults;
    mapping(uint256 => mapping(uint32 => mapping(address => bool))) private _guardianApprovedEpoch;

    event VaultCreated(
        uint256 indexed vaultId,
        address indexed grantor,
        uint8 presetType,
        uint64 unlockTime,
        uint64 inactivityPeriod,
        uint64 vetoWindow,
        uint8 guardianThreshold
    );

    event VaultFunded(uint256 indexed vaultId, address indexed grantor, uint64 timestamp);

    /// @notice Generic event emitted identically for heartbeat check-in, veto, or silent split update.
    event TrustSynced(uint256 indexed vaultId, uint32 syncCount, uint64 timestamp);

    event TriggerApprovalRecorded(
        uint256 indexed vaultId,
        uint32 indexed triggerEpoch,
        uint8 approvalCount,
        uint8 threshold
    );

    event TriggerPendingStarted(
        uint256 indexed vaultId,
        uint32 indexed triggerEpoch,
        uint64 triggerInitiatedAt,
        uint64 executableAt
    );

    event VaultActivated(uint256 indexed vaultId, uint64 timestamp);

    event ShareClaimed(uint256 indexed vaultId, address indexed beneficiary, uint8 slotIndex);

    event VaultCancelled(uint256 indexed vaultId, address indexed grantor, uint64 timestamp);

    event AuditorUpdated(uint256 indexed vaultId, address indexed auditor);

    event ReceiptSharedWithAuditor(
        uint256 indexed vaultId,
        uint8 indexed slotIndex,
        address indexed auditor
    );

    error VaultNotFound(uint256 vaultId);
    error NotGrantor(uint256 vaultId);
    error InvalidState(VaultState current);
    error InvalidBeneficiaries();
    error InvalidGuardians();
    error MissingReleasePath();
    error NotGuardian(uint256 vaultId);
    error AlreadyApprovedEpoch(uint32 epoch);
    error TriggerNotReady();
    error NotBeneficiary(uint256 vaultId);
    error AlreadyClaimed(uint256 vaultId, uint8 slotIndex);

    constructor(address tokenAddress) {
        if (tokenAddress == address(0)) {
            revert InvalidBeneficiaries();
        }
        token = IERC7984(tokenAddress);
    }

    modifier vaultExists(uint256 vaultId) {
        if (_vaults[vaultId].grantor == address(0)) {
            revert VaultNotFound(vaultId);
        }
        _;
    }

    modifier onlyGrantor(uint256 vaultId) {
        if (_vaults[vaultId].grantor != msg.sender) {
            revert NotGrantor(vaultId);
        }
        _;
    }

    /**
     * @notice Creates a new confidential 4-slot trust vault.
     *         If encrypted weights fail sum == 10_000 or exceed 10_000 individually,
     *         branchlessly falls back to [10_000, 0, 0, 0] with zero async revert.
     */
    function createVault(
        uint8 presetType,
        address[MAX_SLOTS] calldata beneficiaries,
        address[] calldata guardians,
        uint8 guardianThreshold,
        uint64 unlockTime,
        uint64 inactivityPeriod,
        uint64 vetoWindow,
        externalEuint16[MAX_SLOTS] calldata encWeights,
        bytes calldata weightsProof
    ) external returns (uint256 vaultId) {
        if (presetType > uint8(PresetType.DiscreetSyndicateSplit)) {
            revert InvalidState(VaultState.Active);
        }

        _validateBeneficiaries(beneficiaries);
        _validateGuardians(guardians, guardianThreshold);

        if (guardianThreshold == 0 && unlockTime == 0 && inactivityPeriod == 0) {
            revert MissingReleasePath();
        }

        vaultId = nextVaultId++;
        Vault storage v = _vaults[vaultId];
        uint64 nowTs = uint64(block.timestamp);

        v.grantor = msg.sender;
        v.presetType = PresetType(presetType);
        v.state = VaultState.Active;
        v.createdAt = nowTs;
        v.lastHeartbeat = nowTs;
        v.unlockTime = unlockTime;
        v.inactivityPeriod = inactivityPeriod;
        v.vetoWindow = vetoWindow;
        v.guardianThreshold = guardianThreshold;
        v.guardianCount = uint8(guardians.length);
        v.triggerEpoch = 1;

        for (uint256 i = 0; i < MAX_SLOTS; i++) {
            v.beneficiaries[i] = beneficiaries[i];
        }
        for (uint256 g = 0; g < guardians.length; g++) {
            v.guardians[g] = guardians[g];
        }

        euint64 zeroPrincipal = FHE.asEuint64(0);
        v.principal = zeroPrincipal;
        FHE.allowThis(zeroPrincipal);
        FHE.allow(zeroPrincipal, msg.sender);

        euint16[MAX_SLOTS] memory candidate = _decodeWeights(encWeights, weightsProof);
        ebool isValid = _checkWeightsValid(candidate);

        for (uint256 i = 0; i < MAX_SLOTS; i++) {
            euint16 fallbackWeight = FHE.asEuint16(i == 0 ? TOTAL_BPS : 0);
            euint16 chosen = FHE.select(isValid, candidate[i], fallbackWeight);
            v.weightsBps[i] = chosen;
            FHE.allowThis(chosen);
            FHE.allow(chosen, msg.sender);
        }

        emit VaultCreated(
            vaultId,
            msg.sender,
            presetType,
            unlockTime,
            inactivityPeriod,
            vetoWindow,
            guardianThreshold
        );
    }

    /**
     * @notice Deposits encrypted ERC-7984 tokens into the vault.
     *         Caller must first authorize this vault via token.setOperator().
     *         Uses the returned transferred ciphertext so insufficient balance
     *         credits 0 branchlessly instead of inflating vault principal.
     */
    function deposit(
        uint256 vaultId,
        externalEuint64 encAmount,
        bytes calldata inputProof
    ) external vaultExists(vaultId) onlyGrantor(vaultId) {
        Vault storage v = _vaults[vaultId];
        if (v.state != VaultState.Active) {
            revert InvalidState(v.state);
        }

        euint64 requested = FHE.fromExternal(encAmount, inputProof);
        FHE.allowTransient(requested, address(token));

        euint64 transferred = token.confidentialTransferFrom(msg.sender, address(this), requested);
        euint64 nextPrincipal = FHE.add(v.principal, transferred);
        v.principal = nextPrincipal;

        FHE.allowThis(nextPrincipal);
        FHE.allow(nextPrincipal, msg.sender);
        if (v.auditor != address(0)) {
            FHE.allow(nextPrincipal, v.auditor);
        }

        emit VaultFunded(vaultId, msg.sender, uint64(block.timestamp));
    }

    /**
     * @notice Unified heartbeat, trigger veto, and silent split rebalance.
     *         Always overwrites all 4 encrypted slots and emits a single generic
     *         TrustSynced event so routine check-ins are indistinguishable from
     *         quietly reducing an allocation from 30% to 0%.
     */
    function syncTrust(
        uint256 vaultId,
        externalEuint16[MAX_SLOTS] calldata encWeights,
        bytes calldata weightsProof
    ) external vaultExists(vaultId) onlyGrantor(vaultId) {
        Vault storage v = _vaults[vaultId];
        if (v.state != VaultState.Active && v.state != VaultState.TriggerPending) {
            revert InvalidState(v.state);
        }

        uint64 nowTs = uint64(block.timestamp);
        v.lastHeartbeat = nowTs;

        // Branchless-safe veto reset when grantor checks in during TriggerPending.
        if (v.state == VaultState.TriggerPending) {
            v.state = VaultState.Active;
            v.triggerApprovals = 0;
            v.triggerInitiatedAt = 0;
            v.triggerEpoch += 1;
        }

        euint16[MAX_SLOTS] memory candidate = _decodeWeights(encWeights, weightsProof);
        ebool isValid = _checkWeightsValid(candidate);

        for (uint256 i = 0; i < MAX_SLOTS; i++) {
            euint16 updated = FHE.select(isValid, candidate[i], v.weightsBps[i]);
            v.weightsBps[i] = updated;
            FHE.allowThis(updated);
            FHE.allow(updated, msg.sender);
        }

        v.syncCount += 1;
        emit TrustSynced(vaultId, v.syncCount, nowTs);
    }

    /**
     * @notice Trusted guardian approval toward starting the veto countdown.
     */
    function approveTrigger(uint256 vaultId) external vaultExists(vaultId) {
        Vault storage v = _vaults[vaultId];
        if (v.state != VaultState.Active) {
            revert InvalidState(v.state);
        }
        if (v.guardianThreshold == 0 || !_isGuardian(v, msg.sender)) {
            revert NotGuardian(vaultId);
        }
        uint32 epoch = v.triggerEpoch;
        if (_guardianApprovedEpoch[vaultId][epoch][msg.sender]) {
            revert AlreadyApprovedEpoch(epoch);
        }

        _guardianApprovedEpoch[vaultId][epoch][msg.sender] = true;
        v.triggerApprovals += 1;

        emit TriggerApprovalRecorded(vaultId, epoch, v.triggerApprovals, v.guardianThreshold);

        if (v.triggerApprovals >= v.guardianThreshold) {
            uint64 nowTs = uint64(block.timestamp);
            v.state = VaultState.TriggerPending;
            v.triggerInitiatedAt = nowTs;
            emit TriggerPendingStarted(vaultId, epoch, nowTs, nowTs + v.vetoWindow);
        }
    }

    /**
     * @notice Optional inactivity fallback trigger once lastHeartbeat + inactivityPeriod passes.
     */
    function initiateInactivityTrigger(uint256 vaultId) external vaultExists(vaultId) {
        Vault storage v = _vaults[vaultId];
        if (v.state != VaultState.Active) {
            revert InvalidState(v.state);
        }
        if (v.inactivityPeriod == 0 || block.timestamp < uint256(v.lastHeartbeat) + v.inactivityPeriod) {
            revert TriggerNotReady();
        }

        uint64 nowTs = uint64(block.timestamp);
        v.state = VaultState.TriggerPending;
        v.triggerInitiatedAt = nowTs;
        emit TriggerPendingStarted(vaultId, v.triggerEpoch, nowTs, nowTs + v.vetoWindow);
    }

    /**
     * @notice Finalizes the trust once vetoWindow expires or unlockTime arrives.
     *         Computes shares homomorphically ONCE with slot 0 as the residuary slot
     *         so sum(finalShares) == principal with zero trapped micro-USDC dust.
     */
    function activateVault(uint256 vaultId) external vaultExists(vaultId) {
        Vault storage v = _vaults[vaultId];
        bool vetoElapsed = v.state == VaultState.TriggerPending &&
            block.timestamp >= uint256(v.triggerInitiatedAt) + v.vetoWindow;
        bool unlockReached = v.state == VaultState.Active &&
            v.unlockTime > 0 &&
            block.timestamp >= v.unlockTime;

        if (!vetoElapsed && !unlockReached) {
            revert TriggerNotReady();
        }

        v.state = VaultState.Activated;
        euint64 principal = v.principal;
        euint64 sum123 = FHE.asEuint64(0);

        for (uint256 i = 1; i < MAX_SLOTS; i++) {
            euint64 weight64 = FHE.asEuint64(v.weightsBps[i]);
            euint64 share = FHE.div(FHE.mul(principal, weight64), uint64(TOTAL_BPS));
            v.finalShares[i] = share;
            sum123 = FHE.add(sum123, share);
            FHE.allowThis(share);
            FHE.allow(share, v.beneficiaries[i]);
        }

        euint64 residuary = FHE.sub(principal, sum123);
        v.finalShares[0] = residuary;
        FHE.allowThis(residuary);
        FHE.allow(residuary, v.beneficiaries[0]);

        emit VaultActivated(vaultId, uint64(block.timestamp));
    }

    /**
     * @notice Zero-masked pull claim. Every listed beneficiary slot executes a real
     *         ERC-7984 confidentialTransfer even if their encrypted share equals 0.
     */
    function claim(uint256 vaultId) external vaultExists(vaultId) {
        Vault storage v = _vaults[vaultId];
        if (v.state != VaultState.Activated) {
            revert InvalidState(v.state);
        }

        (bool found, uint8 slotIndex) = _findSlot(v, msg.sender);
        if (!found) {
            revert NotBeneficiary(vaultId);
        }
        if (v.claimed[slotIndex]) {
            revert AlreadyClaimed(vaultId, slotIndex);
        }

        v.claimed[slotIndex] = true;
        euint64 share = v.finalShares[slotIndex];
        FHE.allowTransient(share, address(token));

        euint64 paid = token.confidentialTransfer(msg.sender, share);
        v.claimedReceipts[slotIndex] = paid;
        FHE.allowThis(paid);
        FHE.allow(paid, msg.sender);

        emit ShareClaimed(vaultId, msg.sender, slotIndex);
    }

    /**
     * @notice Allows the grantor to cancel before activation and reclaim full encrypted principal.
     */
    function cancelAndReclaim(
        uint256 vaultId
    ) external vaultExists(vaultId) onlyGrantor(vaultId) {
        Vault storage v = _vaults[vaultId];
        if (v.state != VaultState.Active && v.state != VaultState.TriggerPending) {
            revert InvalidState(v.state);
        }

        euint64 refundAmount = v.principal;
        euint64 zero = FHE.asEuint64(0);
        v.principal = zero;
        v.state = VaultState.Cancelled;

        FHE.allowThis(zero);
        FHE.allow(zero, msg.sender);
        FHE.allowTransient(refundAmount, address(token));
        token.confidentialTransfer(msg.sender, refundAmount);

        emit VaultCancelled(vaultId, msg.sender, uint64(block.timestamp));
    }

    /**
     * @notice Grants an auditor read-only ACL access to the vault's encrypted principal total
     *         (never exposes individual beneficiary weight splits).
     */
    function setAuditor(
        uint256 vaultId,
        address auditor
    ) external vaultExists(vaultId) onlyGrantor(vaultId) {
        Vault storage v = _vaults[vaultId];
        v.auditor = auditor;
        if (auditor != address(0)) {
            FHE.allow(v.principal, auditor);
        }
        emit AuditorUpdated(vaultId, auditor);
    }

    /**
     * @notice Allows a beneficiary to selectively disclose only their own claimed receipt
     *         to an accountant, attorney, or tax auditor.
     */
    function grantReceiptToAuditor(
        uint256 vaultId,
        address auditor
    ) external vaultExists(vaultId) {
        Vault storage v = _vaults[vaultId];
        if (auditor == address(0)) {
            revert InvalidBeneficiaries();
        }
        (bool found, uint8 slotIndex) = _findSlot(v, msg.sender);
        if (!found) {
            revert NotBeneficiary(vaultId);
        }
        if (!v.claimed[slotIndex]) {
            revert InvalidState(v.state);
        }

        FHE.allow(v.claimedReceipts[slotIndex], auditor);
        emit ReceiptSharedWithAuditor(vaultId, slotIndex, auditor);
    }

    // -------------------------------------------------------------------------
    // Views (return opaque ciphertext handles; KMS enforces ACL on decryption)
    // -------------------------------------------------------------------------

    function getVaultMeta(
        uint256 vaultId
    )
        external
        view
        vaultExists(vaultId)
        returns (
            address grantor,
            address auditor,
            uint8 presetType,
            uint8 state,
            uint64 createdAt,
            uint64 lastHeartbeat,
            uint64 unlockTime,
            uint64 inactivityPeriod,
            uint64 vetoWindow,
            uint64 triggerInitiatedAt,
            uint8 guardianThreshold,
            uint8 guardianCount,
            uint8 triggerApprovals,
            uint32 triggerEpoch,
            uint32 syncCount,
            address[MAX_SLOTS] memory beneficiaries,
            address[MAX_GUARDIANS] memory guardians
        )
    {
        Vault storage v = _vaults[vaultId];
        return (
            v.grantor,
            v.auditor,
            uint8(v.presetType),
            uint8(v.state),
            v.createdAt,
            v.lastHeartbeat,
            v.unlockTime,
            v.inactivityPeriod,
            v.vetoWindow,
            v.triggerInitiatedAt,
            v.guardianThreshold,
            v.guardianCount,
            v.triggerApprovals,
            v.triggerEpoch,
            v.syncCount,
            v.beneficiaries,
            v.guardians
        );
    }

    function getEncryptedPrincipal(
        uint256 vaultId
    ) external view vaultExists(vaultId) returns (euint64) {
        return _vaults[vaultId].principal;
    }

    function getEncryptedWeight(
        uint256 vaultId,
        uint8 slotIndex
    ) external view vaultExists(vaultId) returns (euint16) {
        if (slotIndex >= MAX_SLOTS) revert InvalidBeneficiaries();
        return _vaults[vaultId].weightsBps[slotIndex];
    }

    function getEncryptedShare(
        uint256 vaultId,
        uint8 slotIndex
    ) external view vaultExists(vaultId) returns (euint64) {
        if (slotIndex >= MAX_SLOTS) revert InvalidBeneficiaries();
        return _vaults[vaultId].finalShares[slotIndex];
    }

    function getClaimedReceipt(
        uint256 vaultId,
        uint8 slotIndex
    ) external view vaultExists(vaultId) returns (euint64) {
        if (slotIndex >= MAX_SLOTS) revert InvalidBeneficiaries();
        return _vaults[vaultId].claimedReceipts[slotIndex];
    }

    function hasSlotClaimed(
        uint256 vaultId,
        uint8 slotIndex
    ) external view vaultExists(vaultId) returns (bool) {
        if (slotIndex >= MAX_SLOTS) revert InvalidBeneficiaries();
        return _vaults[vaultId].claimed[slotIndex];
    }

    function getSlotOf(
        uint256 vaultId,
        address account
    ) external view vaultExists(vaultId) returns (bool found, uint8 slotIndex) {
        return _findSlot(_vaults[vaultId], account);
    }

    function isGuardian(
        uint256 vaultId,
        address account
    ) external view vaultExists(vaultId) returns (bool) {
        return _isGuardian(_vaults[vaultId], account);
    }

    function hasGuardianApproved(
        uint256 vaultId,
        uint32 epoch,
        address guardian
    ) external view vaultExists(vaultId) returns (bool) {
        return _guardianApprovedEpoch[vaultId][epoch][guardian];
    }

    // -------------------------------------------------------------------------
    // Internal helpers
    // -------------------------------------------------------------------------

    function _decodeWeights(
        externalEuint16[MAX_SLOTS] calldata encWeights,
        bytes calldata weightsProof
    ) internal returns (euint16[MAX_SLOTS] memory weights) {
        for (uint256 i = 0; i < MAX_SLOTS; i++) {
            weights[i] = FHE.fromExternal(encWeights[i], weightsProof);
        }
    }

    /**
     * @dev Widens each euint16 weight to euint32 before summing to prevent uint16 wraparound
     *      attacks (e.g., [40000, 35536, 0, 0] overflowing to 10000 mod 65536).
     */
    function _checkWeightsValid(
        euint16[MAX_SLOTS] memory weights
    ) internal returns (ebool isValid) {
        euint32 sum32 = FHE.asEuint32(0);
        ebool allBounded = FHE.asEbool(true);
        euint32 maxBps32 = FHE.asEuint32(uint32(TOTAL_BPS));

        for (uint256 i = 0; i < MAX_SLOTS; i++) {
            euint32 w32 = FHE.asEuint32(weights[i]);
            allBounded = FHE.and(allBounded, FHE.le(w32, maxBps32));
            sum32 = FHE.add(sum32, w32);
        }

        isValid = FHE.and(allBounded, FHE.eq(sum32, maxBps32));
    }

    function _validateBeneficiaries(address[MAX_SLOTS] calldata beneficiaries) internal pure {
        for (uint256 i = 0; i < MAX_SLOTS; i++) {
            if (beneficiaries[i] == address(0)) {
                revert InvalidBeneficiaries();
            }
            for (uint256 j = i + 1; j < MAX_SLOTS; j++) {
                if (beneficiaries[i] == beneficiaries[j]) {
                    revert InvalidBeneficiaries();
                }
            }
        }
    }

    function _validateGuardians(
        address[] calldata guardians,
        uint8 threshold
    ) internal pure {
        if (guardians.length > MAX_GUARDIANS || threshold > guardians.length) {
            revert InvalidGuardians();
        }
        for (uint256 i = 0; i < guardians.length; i++) {
            if (guardians[i] == address(0)) {
                revert InvalidGuardians();
            }
            for (uint256 j = i + 1; j < guardians.length; j++) {
                if (guardians[i] == guardians[j]) {
                    revert InvalidGuardians();
                }
            }
        }
    }

    function _isGuardian(Vault storage v, address account) internal view returns (bool) {
        for (uint256 i = 0; i < v.guardianCount; i++) {
            if (v.guardians[i] == account) {
                return true;
            }
        }
        return false;
    }

    function _findSlot(
        Vault storage v,
        address account
    ) internal view returns (bool found, uint8 slotIndex) {
        for (uint256 i = 0; i < MAX_SLOTS; i++) {
            if (v.beneficiaries[i] == account) {
                return (true, uint8(i));
            }
        }
        return (false, 0);
    }
}
