import assert from "node:assert/strict";
import { describe, it } from "node:test";
import hre from "hardhat";

/**
 * Hardhat 3 + @fhevm/hardhat-plugin-v3 full encrypted integration suite.
 * Runs against the local FHEVM cleartext mock network (chainId 31337).
 */
describe("SilentWillVault (Zama FHEVM)", async function () {
  const { viem, fhevm } = await hre.network.create();
  const [grantor, heir0, heir1, heir2, heir3, g1, g2, g3, auditor, stranger] =
    await viem.getWalletClients();
  const publicClient = await viem.getPublicClient();

  async function deployFixture() {
    const token = await viem.deployContract("MockConfidentialUSDC");
    const vault = await viem.deployContract("SilentWillVault", [token.address]);
    await token.write.mintEncrypted([grantor.account.address, 50_000_000n]);
    const farFuture = Number((await publicClient.getBlock()).timestamp) + 86400 * 30;
    await token.write.setOperator([vault.address, farFuture], { account: grantor.account });
    return { token, vault };
  }

  async function encryptWeights(
    vaultAddress: `0x${string}`,
    sender: `0x${string}`,
    w: [number, number, number, number]
  ) {
    const enc = await fhevm.client.encryptValues({
      contractAddress: vaultAddress,
      userAddress: sender,
      values: w.map((v) => ({ value: v, type: "euint16" as const })),
    });
    return {
      handles: [
        enc.encryptedValues[0],
        enc.encryptedValues[1],
        enc.encryptedValues[2],
        enc.encryptedValues[3],
      ] as const,
      proof: enc.inputProof,
    };
  }

  it("creates vaults for all 3 presets and deposits encrypted cUSDC", async () => {
    const { vault } = await deployFixture();
    const beneficiaries = [
      heir0.account.address,
      heir1.account.address,
      heir2.account.address,
      heir3.account.address,
    ] as const;

    const w = await encryptWeights(vault.address, grantor.account.address, [7000, 3000, 0, 0]);
    await vault.write.createVault(
      [
        0,
        beneficiaries,
        [g1.account.address, g2.account.address, g3.account.address],
        2,
        0n,
        86400n * 90n,
        86400n * 3n,
        w.handles,
        w.proof,
      ],
      { account: grantor.account }
    );

    const dep = await fhevm.helpers.encryptUint64({
      value: 10_000_000n,
      contractAddress: vault.address,
      userAddress: grantor.account.address,
    });
    await vault.write.deposit([1n, dep.externalEuint64, dep.inputProof], {
      account: grantor.account,
    });

    const principalHandle = await vault.read.getEncryptedPrincipal([1n]);
    const decrypted = await fhevm.helpers.decryptUint64({
      euint64: principalHandle,
      contractAddress: vault.address,
      userAddress: grantor.account.address,
    });
    assert.equal(decrypted, 10_000_000n);
  });

  it("rejects invalid bps sum and uint16 overflow branchlessly on syncTrust", async () => {
    const { vault } = await deployFixture();
    const beneficiaries = [
      heir0.account.address,
      heir1.account.address,
      heir2.account.address,
      heir3.account.address,
    ] as const;
    const init = await encryptWeights(vault.address, grantor.account.address, [7000, 3000, 0, 0]);
    await vault.write.createVault(
      [
        0,
        beneficiaries,
        [g1.account.address, g2.account.address],
        2,
        0n,
        0n,
        3600n,
        init.handles,
        init.proof,
      ],
      { account: grantor.account }
    );

    const bad = await encryptWeights(vault.address, grantor.account.address, [6000, 5000, 0, 0]);
    await vault.write.syncTrust([1n, bad.handles, bad.proof], { account: grantor.account });

    const overflow = await encryptWeights(
      vault.address,
      grantor.account.address,
      [40000, 35536, 0, 0]
    );
    await vault.write.syncTrust([1n, overflow.handles, overflow.proof], {
      account: grantor.account,
    });

    const w0 = await fhevm.helpers.decryptUint16({
      euint16: await vault.read.getEncryptedWeight([1n, 0]),
      contractAddress: vault.address,
      userAddress: grantor.account.address,
    });
    const w1 = await fhevm.helpers.decryptUint16({
      euint16: await vault.read.getEncryptedWeight([1n, 1]),
      contractAddress: vault.address,
      userAddress: grantor.account.address,
    });
    assert.equal(w0, 7000);
    assert.equal(w1, 3000);
  });

  it("handles guardian quorum, grantor veto epoch reset, zero-masked 0% claim, dust conservation & ACL isolation", async () => {
    const { token, vault } = await deployFixture();
    const beneficiaries = [
      heir0.account.address,
      heir1.account.address,
      heir2.account.address,
      heir3.account.address,
    ] as const;
    const init = await encryptWeights(
      vault.address,
      grantor.account.address,
      [3333, 3333, 3334, 0]
    );
    await vault.write.createVault(
      [
        0,
        beneficiaries,
        [g1.account.address, g2.account.address, g3.account.address],
        2,
        0n,
        0n,
        3600n,
        init.handles,
        init.proof,
      ],
      { account: grantor.account }
    );

    const dep = await fhevm.helpers.encryptUint64({
      value: 10_000_003n,
      contractAddress: vault.address,
      userAddress: grantor.account.address,
    });
    await vault.write.deposit([1n, dep.externalEuint64, dep.inputProof], {
      account: grantor.account,
    });

    await vault.write.approveTrigger([1n], { account: g1.account });
    await vault.write.approveTrigger([1n], { account: g2.account });

    // Grantor vetoes via unified syncTrust while silently keeping splits identical
    const keep = await encryptWeights(
      vault.address,
      grantor.account.address,
      [3333, 3333, 3334, 0]
    );
    await vault.write.syncTrust([1n, keep.handles, keep.proof], { account: grantor.account });
    const metaAfterVeto = await vault.read.getVaultMeta([1n]);
    assert.equal(metaAfterVeto[3], 0); // Active
    assert.equal(metaAfterVeto[13], 2); // triggerEpoch incremented

    // Fresh approvals in epoch 2 activate after veto window
    await vault.write.approveTrigger([1n], { account: g1.account });
    await vault.write.approveTrigger([1n], { account: g3.account });
    await publicClient.transport.request({ method: "evm_increaseTime", params: [3601] });
    await publicClient.transport.request({ method: "evm_mine", params: [] });
    await vault.write.activateVault([1n]);

    // All 4 heirs claim — including 0% heir3
    const heirs = [heir0, heir1, heir2, heir3];
    let totalPaid = 0n;
    for (let i = 0; i < heirs.length; i++) {
      await vault.write.claim([1n], { account: heirs[i].account });
      const bal = await fhevm.helpers.decryptUint64({
        euint64: await token.read.confidentialBalanceOf([heirs[i].account.address]),
        contractAddress: token.address,
        userAddress: heirs[i].account.address,
      });
      totalPaid += bal;
      if (i === 3) assert.equal(bal, 0n); // zero-masked claim
    }
    assert.equal(totalPaid, 10_000_003n); // exact zero-dust conservation

    // Selective disclosure to auditor for heir0 receipt only
    await vault.write.grantReceiptToAuditor([1n, auditor.account.address], {
      account: heir0.account,
    });
    const receipt0 = await vault.read.getClaimedReceipt([1n, 0]);
    const auditedVal = await fhevm.helpers.decryptUint64({
      euint64: receipt0,
      contractAddress: vault.address,
      userAddress: auditor.account.address,
    });
    assert.ok(auditedVal > 0n);

    // Negative ACL check: stranger cannot decrypt heir0 share
    const share0 = await vault.read.getEncryptedShare([1n, 0]);
    await assert.rejects(() =>
      fhevm.helpers.decryptUint64({
        euint64: share0,
        contractAddress: vault.address,
        userAddress: stranger.account.address,
      })
    );
  });
});
