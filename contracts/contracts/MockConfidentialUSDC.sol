// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {FHE, euint64, ebool} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaMultiChainConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {IERC7984} from "./IERC7984.sol";

/**
 * @title MockConfidentialUSDC
 * @notice Local Hardhat FHEVM test mock implementing ERC-7984 confidential
 *         transfers with branchless FHE.ge + FHE.select solvency checks.
 *         Do NOT deploy to production; BSC Testnet uses Zama's official
 *         cUSDCMock (0xbD875FBC6048461f703691793049Da082CeF9e78).
 */
contract MockConfidentialUSDC is ZamaMultiChainConfig, IERC7984 {
    string public constant name = "Mock Confidential USDC";
    string public constant symbol = "mcUSDC";
    uint8 public constant decimals = 6;

    mapping(address => euint64) private _balances;
    mapping(address => mapping(address => uint48)) private _operators;

    error UnauthorizedOperator(address holder, address spender);

    function confidentialBalanceOf(address account) external view override returns (euint64) {
        return _balances[account];
    }

    function setOperator(address operator, uint48 until) external override {
        _operators[msg.sender][operator] = until;
        emit OperatorSet(msg.sender, operator, until);
    }

    function isOperator(address holder, address spender) public view override returns (bool) {
        return holder == spender || block.timestamp <= _operators[holder][spender];
    }

    function mintEncrypted(address to, uint64 amount) external {
        euint64 current = _balances[to];
        euint64 minted = FHE.asEuint64(amount);
        euint64 next = FHE.isInitialized(current) ? FHE.add(current, minted) : minted;
        _balances[to] = next;
        FHE.allowThis(next);
        FHE.allow(next, to);
        emit ConfidentialTransfer(address(0), to, minted);
    }

    function confidentialTransfer(
        address to,
        euint64 amount
    ) external override returns (euint64 transferred) {
        return _transfer(msg.sender, to, amount);
    }

    function confidentialTransferFrom(
        address from,
        address to,
        euint64 amount
    ) external override returns (euint64 transferred) {
        if (!isOperator(from, msg.sender)) {
            revert UnauthorizedOperator(from, msg.sender);
        }
        return _transfer(from, to, amount);
    }

    function _transfer(
        address from,
        address to,
        euint64 amount
    ) internal returns (euint64 transferred) {
        euint64 fromBal = _balances[from];
        if (!FHE.isInitialized(fromBal)) {
            fromBal = FHE.asEuint64(0);
        }

        ebool canTransfer = FHE.ge(fromBal, amount);
        transferred = FHE.select(canTransfer, amount, FHE.asEuint64(0));

        euint64 newFromBal = FHE.sub(fromBal, transferred);
        _balances[from] = newFromBal;
        FHE.allowThis(newFromBal);
        FHE.allow(newFromBal, from);

        euint64 toBal = _balances[to];
        euint64 newToBal = FHE.isInitialized(toBal)
            ? FHE.add(toBal, transferred)
            : transferred;
        _balances[to] = newToBal;
        FHE.allowThis(newToBal);
        FHE.allow(newToBal, to);

        FHE.allowThis(transferred);
        FHE.allow(transferred, from);
        FHE.allow(transferred, to);
        FHE.allow(transferred, msg.sender);

        emit ConfidentialTransfer(from, to, transferred);
    }
}
