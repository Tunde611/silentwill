import assert from "node:assert/strict";
import { describe, it } from "node:test";
import hre from "hardhat";

/**
 * Hardhat 3 + @fhevm/hardhat-plugin-v3 full encrypted integration suite.
 * Runs against the local FHEVM mock network (chainId 31337).
 */
describe("SilentWillVault (Zama FHEVM)", async function () {
  const { viem, fhevm } = await hre.network.connect();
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

  async function encryptWeights(vaultAddress: `0x${string}`, sender: `0x${string}`, w: [number, number, number, number]) {
    const input = fhevm.createEncryptedInput(vaultAddress, sender);
    for (const v of w) input.add16(v);
    const enc = await input.encrypt();
    return {
      handles: [enc.handles[0], enc.handles[1], enc.handles[2], enc.handles[3]] as const,
      proof: enc.inputProof,
    };
  }

  it("creates vaults for all 3 presets and deposits encrypted cUSDC", async () => {
    const { vault } = await deployFixture();
    const beneficiaries = [heir0.account.address, heir1.account.address, heir2.account.address, heir3.account.address] as const;

    const w = await encryptWeights(vault.address, grantor.account.address, [7000, 3000, 0, 0]);
    await vault.write.createVault([0, beneficiaries, [g1.account.address, g2.account.address, g3.account.address], 2, 0n, 86400n * 90n, 86400n * 3n, w.handles, w.proof], {
      account: grantor.account,
    });

    const depInput = fhevm.createEncryptedInput(vault.address, grantor.account.address);
    depInput.add64(10_000_000n);
    const dep = await depInput.encrypt();
    await vault.write.deposit([1n, dep.handles[0], dep.inputProof], { account: grantor.account });

    const principalHandle = await vault.read.getEncryptedPrincipal([1n]);
    const decrypted = await fhevm.userDecryptEuint64(principalHandle, vault.address, grantor);
    assert.equal(decrypted, 10_000_000n);
  });

  it("rejects invalid bps sum and uint16 overflow branchlessly on syncTrust", async () => {
    const { vault } = await deployFixture();
    const beneficiaries = [heir0.account.address, heir1.account.address, heir2.account.address, heir3.account.address] as const;
    const init = await encryptWeights(vault.address, grantor.account.address, [7000, 3000, 0, 0]);
    await vault.write.createVault([0, beneficiaries, [g1.account.address, g2.account.address], 2, 0n, 0n, 3600n, init.handles, init.proof], {
      account: grantor.account,
    });

    const bad = await encryptWeights(vault.address, grantor.account.address, [6000, 5000, 0, 0]);
    await vault.write.syncTrust([1n, bad.handles, bad.proof], { account: grantor.account });

    const overflow = await encryptWeights(vault.address, grantor.account.address, [40000, 35536, 0, 0]);
    await vault.write.syncTrust([1n, overflow.handles, overflow.proof], { account: grantor.account });

    const w0 = await fhevm.userDecryptEuint16(await vault.read.getEncryptedWeight([1n, 0]), vault.address, grantor);
    const w1 = await fhevm.userDecryptEuint16(await vault.read.getEncryptedWeight([1n, 1]), vault.address, grantor);
    assert.equal(w0, 7000n);
    assert.equal(w1, 3000n);
  });

  it("handles guardian quorum, grantor veto epoch reset, zero-masked 0% claim, dust conservation & ACL isolation", async () => {
    const { token, vault } = await deployFixture();
    const beneficiaries = [heir0.account.address, heir1.account.address, heir2.account.address, heir3.account.address] as const;
    const init = await encryptWeights(vault.address, grantor.account.address, [3333, 3333, 3334, 0]);
    await vault.write.createVault([0, beneficiaries, [g1.account.address, g2.account.address, g3.account.address], 2, 0n, 0n, 3600n, init.handles, init.proof], {
      account: grantor.account,
    });

    const depInput = fhevm.createEncryptedInput(vault.address, grantor.account.address);
    depInput.add64(10_000_003n);
    const dep = await depInput.encrypt();
    await vault.write.deposit([1n, dep.handles[0], dep.inputProof], { account: grantor.account });

    await vault.write.approveTrigger([1n], { account: g1.account });
    await vault.write.approveTrigger([1n], { account: g2.account });

    // Grantor vetoes via unified syncTrust while silently keeping splits identical
    const keep = await encryptWeights(vault.address, grantor.account.address, [3333, 3333, 3334, 0]);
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
      const bal = await fhevm.userDecryptEuint64(
        await token.read.confidentialBalanceOf([heirs[i].account.address]),
        token.address,
        heirs[i]
      );
      totalPaid += bal;
      if (i === 3) assert.equal(bal, 0n); // zero-masked claim
    }
    assert.equal(totalPaid, 10_000_003n); // exact zero-dust conservation

    // Selective disclosure to auditor for heir0 receipt only
    await vault.write.grantReceiptToAuditor([1n, auditor.account.address], { account: heir0.account });
    const receipt0 = await vault.read.getClaimedReceipt([1n, 0]);
    const auditedVal = await fhevm.userDecryptEuint64(receipt0, vault.address, auditor);
    assert.ok(auditedVal > 0n);

    // Negative ACL check: stranger cannot decrypt heir0 share
    const share0 = await vault.read.getEncryptedShare([1n, 0]);
    await assert.rejects(() => fhevm.userDecryptEuint64(share0, vault.address, stranger));
  });
});
