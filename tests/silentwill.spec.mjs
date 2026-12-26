import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { describe, it } from "node:test";

const ROOT = path.resolve(import.meta.dirname, "..");
const SOL_PATH = path.join(ROOT, "contracts", "contracts", "SilentWillVault.sol");
const ABI_PATH = path.join(ROOT, "public", "abi", "SilentWillVault.json");
const MOCK_PATH = path.join(ROOT, "contracts", "contracts", "MockConfidentialUSDC.sol");
const IERC_PATH = path.join(ROOT, "contracts", "contracts", "IERC7984.sol");

const MAX_SLOTS = 4;
const MAX_GUARDIANS = 3;
const TOTAL_BPS = 10_000n;
const ZERO_ADDR = "0x0000000000000000000000000000000000000000";

const State = { Active: 0, TriggerPending: 1, Activated: 2, Cancelled: 3 };

/**
 * Exact-arithmetic FHEVM state-machine & ACL reference engine mirroring
 * SilentWillVault.sol line-for-line for offline verification.
 */
class CiphertextStore {
  constructor() {
    this.nextId = 1;
    this.values = new Map();
    this.acl = new Map();
  }
  mint(val) {
    const h = "0x" + crypto.createHash("sha256").update(`handle:${this.nextId++}:${val}`).digest("hex");
    this.values.set(h, BigInt(val));
    this.acl.set(h, new Set());
    return h;
  }
  allow(handle, addr) {
    if (!this.acl.has(handle)) throw new Error("Unknown handle");
    this.acl.get(handle).add(addr.toLowerCase());
  }
  val(handle) {
    return this.values.get(handle) ?? 0n;
  }
  userDecrypt(handle, caller) {
    if (!this.acl.has(handle)) throw new Error("Unknown handle");
    if (!this.acl.get(handle).has(caller.toLowerCase())) {
      throw new Error(`ACL_DENIED: ${caller} cannot decrypt handle ${handle.slice(0, 10)}`);
    }
    return this.values.get(handle);
  }
}

class SilentWillReference {
  constructor(vaultAddress = "0xVaul700000000000000000000000000000000001") {
    this.vaultAddress = vaultAddress;
    this.now = 1_766_600_000n;
    this.nextVaultId = 1;
    this.fhe = new CiphertextStore();
    this.tokenBalances = new Map();
    this.operators = new Map();
    this.vaults = new Map();
    this.approvedEpoch = new Map();
    this.events = [];
  }

  mintToken(addr, amount) {
    const k = addr.toLowerCase();
    const cur = this.tokenBalances.get(k) ?? 0n;
    this.tokenBalances.set(k, cur + BigInt(amount));
  }

  tokenBalanceOf(addr) {
    return this.tokenBalances.get(addr.toLowerCase()) ?? 0n;
  }

  setOperator(holder, operator, until) {
    this.operators.set(`${holder.toLowerCase()}:${operator.toLowerCase()}`, BigInt(until));
  }

  _checkWeightsValid(rawWeights) {
    let sum32 = 0n;
    let allBounded = true;
    for (let i = 0; i < MAX_SLOTS; i++) {
      const w32 = BigInt(rawWeights[i]) & 0xffffn; // exact uint16 input cast to euint32
      if (w32 > TOTAL_BPS) allBounded = false;
      sum32 += w32;
    }
    return allBounded && sum32 === TOTAL_BPS;
  }

  createVault(caller, presetType, beneficiaries, guardians, guardianThreshold, unlockTime, inactivityPeriod, vetoWindow, weights) {
    if (presetType < 0 || presetType > 2) throw new Error("InvalidState");
    if (beneficiaries.length !== MAX_SLOTS) throw new Error("InvalidBeneficiaries");
    const bSet = new Set(beneficiaries.map((a) => a.toLowerCase()));
    if (bSet.has(ZERO_ADDR) || bSet.size !== MAX_SLOTS) throw new Error("InvalidBeneficiaries");
    if (guardians.length > MAX_GUARDIANS || guardianThreshold > guardians.length) throw new Error("InvalidGuardians");
    const gSet = new Set(guardians.map((a) => a.toLowerCase()));
    if (gSet.has(ZERO_ADDR) || gSet.size !== guardians.length) throw new Error("InvalidGuardians");
    if (guardianThreshold === 0 && BigInt(unlockTime) === 0n && BigInt(inactivityPeriod) === 0n) {
      throw new Error("MissingReleasePath");
    }

    const vaultId = this.nextVaultId++;
    const valid = this._checkWeightsValid(weights);
    const chosen = weights.map((w, i) => {
      const fb = i === 0 ? TOTAL_BPS : 0n;
      const val = valid ? BigInt(w) & 0xffffn : fb;
      const h = this.fhe.mint(val);
      this.fhe.allow(h, this.vaultAddress);
      this.fhe.allow(h, caller);
      return h;
    });

    const principal = this.fhe.mint(0n);
    this.fhe.allow(principal, this.vaultAddress);
    this.fhe.allow(principal, caller);

    this.vaults.set(vaultId, {
      grantor: caller,
      auditor: ZERO_ADDR,
      presetType,
      state: State.Active,
      createdAt: this.now,
      lastHeartbeat: this.now,
      unlockTime: BigInt(unlockTime),
      inactivityPeriod: BigInt(inactivityPeriod),
      vetoWindow: BigInt(vetoWindow),
      triggerInitiatedAt: 0n,
      guardianThreshold,
      guardians: [...guardians],
      triggerApprovals: 0,
      triggerEpoch: 1,
      syncCount: 0,
      beneficiaries: [...beneficiaries],
      claimed: [false, false, false, false],
      principal,
      weightsBps: chosen,
      finalShares: [null, null, null, null],
      claimedReceipts: [null, null, null, null],
    });
    this.events.push({ name: "VaultCreated", vaultId, grantor: caller, presetType });
    return vaultId;
  }

  deposit(vaultId, caller, amount) {
    const v = this._requireVault(vaultId);
    if (v.grantor !== caller) throw new Error("NotGrantor");
    if (v.state !== State.Active) throw new Error("InvalidState");
    const until = this.operators.get(`${caller.toLowerCase()}:${this.vaultAddress.toLowerCase()}`) ?? 0n;
    if (this.now > until) throw new Error("UnauthorizedOperator");

    const req = BigInt(amount);
    const bal = this.tokenBalanceOf(caller);
    const transferred = bal >= req ? req : 0n; // branchless ERC-7984 return semantics
    this.tokenBalances.set(caller.toLowerCase(), bal - transferred);
    this.tokenBalances.set(this.vaultAddress.toLowerCase(), this.tokenBalanceOf(this.vaultAddress) + transferred);

    const next = this.fhe.mint(this.fhe.val(v.principal) + transferred);
    this.fhe.allow(next, this.vaultAddress);
    this.fhe.allow(next, caller);
    if (v.auditor !== ZERO_ADDR) this.fhe.allow(next, v.auditor);
    v.principal = next;
    this.events.push({ name: "VaultFunded", vaultId, grantor: caller, timestamp: this.now });
    return transferred;
  }

  syncTrust(vaultId, caller, weights) {
    const v = this._requireVault(vaultId);
    if (v.grantor !== caller) throw new Error("NotGrantor");
    if (v.state !== State.Active && v.state !== State.TriggerPending) throw new Error("InvalidState");

    v.lastHeartbeat = this.now;
    if (v.state === State.TriggerPending) {
      v.state = State.Active;
      v.triggerApprovals = 0;
      v.triggerInitiatedAt = 0n;
      v.triggerEpoch += 1;
    }

    const valid = this._checkWeightsValid(weights);
    for (let i = 0; i < MAX_SLOTS; i++) {
      const nextVal = valid ? BigInt(weights[i]) & 0xffffn : this.fhe.val(v.weightsBps[i]);
      const h = this.fhe.mint(nextVal);
      this.fhe.allow(h, this.vaultAddress);
      this.fhe.allow(h, caller);
      v.weightsBps[i] = h;
    }
    v.syncCount += 1;
    const evt = { name: "TrustSynced", vaultId, syncCount: v.syncCount, timestamp: this.now };
    this.events.push(evt);
    return evt;
  }

  approveTrigger(vaultId, caller) {
    const v = this._requireVault(vaultId);
    if (v.state !== State.Active) throw new Error("InvalidState");
    if (v.guardianThreshold === 0 || !v.guardians.some((g) => g.toLowerCase() === caller.toLowerCase())) {
      throw new Error("NotGuardian");
    }
    const key = `${vaultId}:${v.triggerEpoch}:${caller.toLowerCase()}`;
    if (this.approvedEpoch.get(key)) throw new Error("AlreadyApprovedEpoch");
    this.approvedEpoch.set(key, true);
    v.triggerApprovals += 1;
    if (v.triggerApprovals >= v.guardianThreshold) {
      v.state = State.TriggerPending;
      v.triggerInitiatedAt = this.now;
      this.events.push({ name: "TriggerPendingStarted", vaultId, triggerEpoch: v.triggerEpoch });
    }
  }

  initiateInactivityTrigger(vaultId) {
    const v = this._requireVault(vaultId);
    if (v.state !== State.Active) throw new Error("InvalidState");
    if (v.inactivityPeriod === 0n || this.now < v.lastHeartbeat + v.inactivityPeriod) {
      throw new Error("TriggerNotReady");
    }
    v.state = State.TriggerPending;
    v.triggerInitiatedAt = this.now;
  }

  activateVault(vaultId) {
    const v = this._requireVault(vaultId);
    const vetoElapsed = v.state === State.TriggerPending && this.now >= v.triggerInitiatedAt + v.vetoWindow;
    const unlockReached = v.state === State.Active && v.unlockTime > 0n && this.now >= v.unlockTime;
    if (!vetoElapsed && !unlockReached) throw new Error("TriggerNotReady");

    v.state = State.Activated;
    const principal = this.fhe.val(v.principal);
    let sum123 = 0n;
    for (let i = 1; i < MAX_SLOTS; i++) {
      const share = (principal * this.fhe.val(v.weightsBps[i])) / TOTAL_BPS;
      sum123 += share;
      const h = this.fhe.mint(share);
      this.fhe.allow(h, this.vaultAddress);
      this.fhe.allow(h, v.beneficiaries[i]);
      v.finalShares[i] = h;
    }
    const residuary = principal - sum123;
    const h0 = this.fhe.mint(residuary);
    this.fhe.allow(h0, this.vaultAddress);
    this.fhe.allow(h0, v.beneficiaries[0]);
    v.finalShares[0] = h0;
    this.events.push({ name: "VaultActivated", vaultId, timestamp: this.now });
  }

  claim(vaultId, caller) {
    const v = this._requireVault(vaultId);
    if (v.state !== State.Activated) throw new Error("InvalidState");
    const slot = v.beneficiaries.findIndex((a) => a.toLowerCase() === caller.toLowerCase());
    if (slot === -1) throw new Error("NotBeneficiary");
    if (v.claimed[slot]) throw new Error("AlreadyClaimed");

    v.claimed[slot] = true;
    const amt = this.fhe.val(v.finalShares[slot]);
    const vBal = this.tokenBalanceOf(this.vaultAddress);
    const paid = vBal >= amt ? amt : 0n;
    this.tokenBalances.set(this.vaultAddress.toLowerCase(), vBal - paid);
    this.tokenBalances.set(caller.toLowerCase(), this.tokenBalanceOf(caller) + paid);

    const rh = this.fhe.mint(paid);
    this.fhe.allow(rh, this.vaultAddress);
    this.fhe.allow(rh, caller);
    v.claimedReceipts[slot] = rh;
    this.events.push({ name: "ShareClaimed", vaultId, beneficiary: caller, slotIndex: slot });
    return rh;
  }

  cancelAndReclaim(vaultId, caller) {
    const v = this._requireVault(vaultId);
    if (v.grantor !== caller) throw new Error("NotGrantor");
    if (v.state !== State.Active && v.state !== State.TriggerPending) throw new Error("InvalidState");
    const refund = this.fhe.val(v.principal);
    const zero = this.fhe.mint(0n);
    this.fhe.allow(zero, this.vaultAddress);
    this.fhe.allow(zero, caller);
    v.principal = zero;
    v.state = State.Cancelled;
    const vBal = this.tokenBalanceOf(this.vaultAddress);
    this.tokenBalances.set(this.vaultAddress.toLowerCase(), vBal - refund);
    this.tokenBalances.set(caller.toLowerCase(), this.tokenBalanceOf(caller) + refund);
    this.events.push({ name: "VaultCancelled", vaultId, grantor: caller, timestamp: this.now });
  }

  setAuditor(vaultId, caller, auditor) {
    const v = this._requireVault(vaultId);
    if (v.grantor !== caller) throw new Error("NotGrantor");
    v.auditor = auditor;
    if (auditor !== ZERO_ADDR) this.fhe.allow(v.principal, auditor);
  }

  grantReceiptToAuditor(vaultId, caller, auditor) {
    const v = this._requireVault(vaultId);
    const slot = v.beneficiaries.findIndex((a) => a.toLowerCase() === caller.toLowerCase());
    if (slot === -1) throw new Error("NotBeneficiary");
    if (!v.claimed[slot]) throw new Error("InvalidState");
    this.fhe.allow(v.claimedReceipts[slot], auditor);
  }

  _requireVault(vaultId) {
    const v = this.vaults.get(vaultId);
    if (!v) throw new Error("VaultNotFound");
    return v;
  }
}

const ADDR = {
  grantor: "0x1111111111111111111111111111111111111111",
  h0: "0x2222222222222222222222222222222222222222",
  h1: "0x3333333333333333333333333333333333333333",
  h2: "0x4444444444444444444444444444444444444444",
  h3: "0x5555555555555555555555555555555555555555",
  g1: "0x6666666666666666666666666666666666666666",
  g2: "0x7777777777777777777777777777777777777777",
  g3: "0x8888888888888888888888888888888888888888",
  auditor: "0x9999999999999999999999999999999999999999",
  stranger: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
};

describe("SilentWillVault Contract & ABI Static Integrity", () => {
  const sol = fs.readFileSync(SOL_PATH, "utf8");
  const abi = JSON.parse(fs.readFileSync(ABI_PATH, "utf8"));

  it("includes ZamaMultiChainConfig, ERC-7984 mock & interface files", () => {
    assert.ok(fs.existsSync(IERC_PATH));
    assert.ok(fs.existsSync(MOCK_PATH));
    assert.match(sol, /contract SilentWillVault is ZamaMultiChainConfig/);
    assert.match(sol, /FHE\.allowTransient/);
    assert.match(sol, /FHE\.select/);
    assert.match(sol, /euint32/);
    assert.match(sol, /triggerEpoch/);
  });

  it("matches every external Solidity function and event in ABI JSON", () => {
    const abiNames = new Set(abi.map((entry) => entry.name).filter(Boolean));
    const expectedFns = [
      "createVault",
      "deposit",
      "syncTrust",
      "approveTrigger",
      "initiateInactivityTrigger",
      "activateVault",
      "claim",
      "cancelAndReclaim",
      "setAuditor",
      "grantReceiptToAuditor",
      "getVaultMeta",
      "getEncryptedPrincipal",
      "getEncryptedWeight",
      "getEncryptedShare",
      "getClaimedReceipt",
      "hasSlotClaimed",
      "getSlotOf",
      "isGuardian",
      "hasGuardianApproved",
    ];
    for (const fn of expectedFns) {
      assert.ok(sol.includes(`function ${fn}(`), `Missing function ${fn} in .sol`);
      assert.ok(abiNames.has(fn), `Missing function ${fn} in ABI`);
    }
    const expectedEvents = [
      "VaultCreated",
      "VaultFunded",
      "TrustSynced",
      "TriggerApprovalRecorded",
      "TriggerPendingStarted",
      "VaultActivated",
      "ShareClaimed",
      "VaultCancelled",
      "AuditorUpdated",
      "ReceiptSharedWithAuditor",
    ];
    for (const ev of expectedEvents) {
      assert.ok(sol.includes(`event ${ev}`), `Missing event ${ev} in .sol`);
      assert.ok(abiNames.has(ev), `Missing event ${ev} in ABI`);
    }
  });
});

describe("SilentWillVault Invariant Reference Engine", () => {
  const bens = [ADDR.h0, ADDR.h1, ADDR.h2, ADDR.h3];
  const guards = [ADDR.g1, ADDR.g2, ADDR.g3];

  it("1. supports all 3 presets and branchless ERC-7984 insufficient-balance deposits", () => {
    const sim = new SilentWillReference();
    sim.mintToken(ADDR.grantor, 10_000_000n);
    sim.setOperator(ADDR.grantor, sim.vaultAddress, sim.now + 10_000n);

    for (let preset = 0; preset <= 2; preset++) {
      const id = sim.createVault(ADDR.grantor, preset, bens, guards, 2, sim.now + 86400n, 86400n, 3600n, [7000, 3000, 0, 0]);
      assert.equal(sim.vaults.get(id).presetType, preset);
    }

    // Over-balance deposit transfers 0 instead of inflating principal
    assert.equal(sim.deposit(1, ADDR.grantor, 99_000_000n), 0n);
    assert.equal(sim.fhe.userDecrypt(sim.vaults.get(1).principal, ADDR.grantor), 0n);

    assert.equal(sim.deposit(1, ADDR.grantor, 10_000_000n), 10_000_000n);
    assert.equal(sim.fhe.userDecrypt(sim.vaults.get(1).principal, ADDR.grantor), 10_000_000n);
  });

  it("2. rejects invalid sum (11000 bps) & uint16 wraparound ([40000, 35536, 0, 0]) branchlessly", () => {
    const sim = new SilentWillReference();
    // Invalid initial weights fall back to [10000, 0, 0, 0]
    const idBadInit = sim.createVault(ADDR.grantor, 0, bens, guards, 2, 0, 3600, 600, [40000, 35536, 0, 0]);
    const vb = sim.vaults.get(idBadInit);
    assert.equal(sim.fhe.userDecrypt(vb.weightsBps[0], ADDR.grantor), 10_000n);
    assert.equal(sim.fhe.userDecrypt(vb.weightsBps[1], ADDR.grantor), 0n);

    // Valid init then invalid syncTrust keeps prior [7000, 3000, 0, 0]
    const id = sim.createVault(ADDR.grantor, 0, bens, guards, 2, 0, 3600, 600, [7000, 3000, 0, 0]);
    sim.syncTrust(id, ADDR.grantor, [6000, 5000, 0, 0]);
    sim.syncTrust(id, ADDR.grantor, [40000, 35536, 0, 0]);
    const v = sim.vaults.get(id);
    assert.equal(sim.fhe.userDecrypt(v.weightsBps[0], ADDR.grantor), 7000n);
    assert.equal(sim.fhe.userDecrypt(v.weightsBps[1], ADDR.grantor), 3000n);
  });

  it("3. silent syncTrust() cuts 30% -> 0% with identical TrustSynced event shape", () => {
    const sim = new SilentWillReference();
    const id = sim.createVault(ADDR.grantor, 0, bens, guards, 2, 0, 3600, 600, [7000, 3000, 0, 0]);
    const e1 = sim.syncTrust(id, ADDR.grantor, [7000, 3000, 0, 0]); // routine heartbeat
    const e2 = sim.syncTrust(id, ADDR.grantor, [8500, 1500, 0, 0]); // quiet rebalance
    const e3 = sim.syncTrust(id, ADDR.grantor, [10000, 0, 0, 0]); // silent disinheritance
    assert.deepEqual(Object.keys(e1), Object.keys(e2));
    assert.deepEqual(Object.keys(e2), Object.keys(e3));
    assert.equal(e3.name, "TrustSynced");
    assert.equal(sim.fhe.userDecrypt(sim.vaults.get(id).weightsBps[1], ADDR.grantor), 0n);
  });

  it("4. enforces 2-of-3 guardian quorum, grantor veto epoch reset & stale replay rejection", () => {
    const sim = new SilentWillReference();
    const id = sim.createVault(ADDR.grantor, 0, bens, guards, 2, 0, 0, 3600, [7000, 3000, 0, 0]);
    sim.approveTrigger(id, ADDR.g1);
    assert.throws(() => sim.approveTrigger(id, ADDR.g1), /AlreadyApprovedEpoch/);
    assert.throws(() => sim.approveTrigger(id, ADDR.stranger), /NotGuardian/);
    sim.approveTrigger(id, ADDR.g2);
    assert.equal(sim.vaults.get(id).state, State.TriggerPending);
    assert.throws(() => sim.activateVault(id), /TriggerNotReady/);

    // Grantor vetoes via unified syncTrust
    sim.syncTrust(id, ADDR.grantor, [7000, 3000, 0, 0]);
    const v = sim.vaults.get(id);
    assert.equal(v.state, State.Active);
    assert.equal(v.triggerEpoch, 2);
    assert.equal(v.triggerApprovals, 0);

    // Same guardians can vote again ONLY in new epoch 2; veto window must pass
    sim.approveTrigger(id, ADDR.g1);
    sim.approveTrigger(id, ADDR.g3);
    sim.now += 3600n;
    sim.activateVault(id);
    assert.equal(v.state, State.Activated);
  });

  it("5. activates via scheduled unlockTime AND optional inactivity fallback", () => {
    const sim = new SilentWillReference();
    const schedId = sim.createVault(ADDR.grantor, 1, bens, [], 0, sim.now + 7200n, 0, 0, [5000, 3000, 2000, 0]);
    assert.throws(() => sim.activateVault(schedId), /TriggerNotReady/);
    sim.now += 7200n;
    sim.activateVault(schedId);
    assert.equal(sim.vaults.get(schedId).state, State.Activated);

    const inactId = sim.createVault(ADDR.grantor, 0, bens, [], 0, 0, 86400n, 1800n, [10000, 0, 0, 0]);
    assert.throws(() => sim.initiateInactivityTrigger(inactId), /TriggerNotReady/);
    sim.now += 86400n;
    sim.initiateInactivityTrigger(inactId);
    assert.equal(sim.vaults.get(inactId).state, State.TriggerPending);
    sim.now += 1800n;
    sim.activateVault(inactId);
    assert.equal(sim.vaults.get(inactId).state, State.Activated);
  });

  it("6. conserves exact odd amount (10_000_003 micro-USDC) with zero dust & zero-masked 0% claim", () => {
    const sim = new SilentWillReference();
    sim.mintToken(ADDR.grantor, 10_000_003n);
    sim.setOperator(ADDR.grantor, sim.vaultAddress, sim.now + 10_000n);
    const id = sim.createVault(ADDR.grantor, 2, bens, guards, 2, sim.now + 100n, 0, 0, [3333, 3333, 3334, 0]);
    sim.deposit(id, ADDR.grantor, 10_000_003n);
    sim.now += 100n;
    sim.activateVault(id);

    let total = 0n;
    const receipts = bens.map((addr) => {
      const rh = sim.claim(id, addr);
      const val = sim.tokenBalanceOf(addr);
      total += val;
      return { addr, rh, val };
    });

    assert.equal(total, 10_000_003n);
    assert.equal(receipts[3].val, 0n); // disinherited slot still received real claim tx
    assert.equal(sim.tokenBalanceOf(sim.vaultAddress), 0n);
    assert.equal(sim.fhe.userDecrypt(receipts[3].rh, ADDR.h3), 0n);
    assert.throws(() => sim.claim(id, ADDR.h0), /AlreadyClaimed/);
  });

  it("7. enforces strict ACL isolation and single-receipt selective auditor disclosure", () => {
    const sim = new SilentWillReference();
    sim.mintToken(ADDR.grantor, 10_000_000n);
    sim.setOperator(ADDR.grantor, sim.vaultAddress, sim.now + 10_000n);
    const id = sim.createVault(ADDR.grantor, 0, bens, guards, 2, sim.now + 10n, 0, 0, [8500, 1500, 0, 0]);
    sim.deposit(id, ADDR.grantor, 10_000_000n);
    sim.now += 10n;
    sim.activateVault(id);

    const r0 = sim.claim(id, ADDR.h0);
    const r1 = sim.claim(id, ADDR.h1);

    // Heir 0 cannot decrypt Heir 1 share or receipt; Stranger cannot decrypt anything
    const v = sim.vaults.get(id);
    assert.throws(() => sim.fhe.userDecrypt(v.finalShares[1], ADDR.h0), /ACL_DENIED/);
    assert.throws(() => sim.fhe.userDecrypt(r1, ADDR.h0), /ACL_DENIED/);
    assert.throws(() => sim.fhe.userDecrypt(v.principal, ADDR.stranger), /ACL_DENIED/);
    assert.throws(() => sim.fhe.userDecrypt(v.weightsBps[0], ADDR.h0), /ACL_DENIED/);

    // Selective auditor gets ONLY principal (from grantor) and r0 (from heir 0) — NEVER r1
    sim.setAuditor(id, ADDR.grantor, ADDR.auditor);
    sim.grantReceiptToAuditor(id, ADDR.h0, ADDR.auditor);
    assert.equal(sim.fhe.userDecrypt(v.principal, ADDR.auditor), 10_000_000n);
    assert.equal(sim.fhe.userDecrypt(r0, ADDR.auditor), 8_500_000n);
    assert.throws(() => sim.fhe.userDecrypt(r1, ADDR.auditor), /ACL_DENIED/);
  });

  it("8. cancelAndReclaim returns full principal and blocks subsequent triggers/claims", () => {
    const sim = new SilentWillReference();
    sim.mintToken(ADDR.grantor, 25_000_000n);
    sim.setOperator(ADDR.grantor, sim.vaultAddress, sim.now + 10_000n);
    const id = sim.createVault(ADDR.grantor, 1, bens, guards, 2, sim.now + 1000n, 0, 600, [5000, 3000, 2000, 0]);
    sim.deposit(id, ADDR.grantor, 25_000_000n);
    assert.throws(() => sim.cancelAndReclaim(id, ADDR.h0), /NotGrantor/);

    sim.cancelAndReclaim(id, ADDR.grantor);
    assert.equal(sim.tokenBalanceOf(ADDR.grantor), 25_000_000n);
    assert.equal(sim.tokenBalanceOf(sim.vaultAddress), 0n);
    assert.equal(sim.vaults.get(id).state, State.Cancelled);
    assert.throws(() => sim.approveTrigger(id, ADDR.g1), /InvalidState/);
    assert.throws(() => sim.claim(id, ADDR.h0), /InvalidState/);
  });
});
