// Client-side Story Mode engine mirroring SilentWillVault.sol invariants 1:1.
// Uses browser Web Crypto SHA-256 to derive realistic opaque 32-byte ciphertext handles.
// Clearly labelled as interactive local simulation (zero real funds).

export const TOTAL_BPS = 10_000;
export const SLOT_COLORS = ["#D1A954", "#36AA80", "#7B93A8", "#8C7B68"];

export const PRESETS = [
  {
    id: 0,
    key: "family",
    title: "Family Will & Emergency Recovery",
    meta: "2-of-3 Trusted People · 3-day safety timer",
    desc: "Protect crypto savings if something happens or you lose access — without exposing balances or sparking family fights.",
    amountMicro: 10_000_000_000n,
    weightsBps: [7000, 3000, 0, 0],
    slots: [
      { label: "Daughter (Main)", addr: "0x71C4...9A2E" },
      { label: "Nephew", addr: "0x39B8...44F1" },
      { label: "Cousin (Hidden 0%)", addr: "0x82D1...C70B" },
      { label: "Reserve Slot", addr: "0x55A0...11D4" },
    ],
    guardians: [
      { label: "Mother", role: "Guardian 1", addr: "0x24F1...88AA" },
      { label: "Sibling", role: "Guardian 2", addr: "0x63E2...19BC" },
      { label: "Family Lawyer", role: "Guardian 3", addr: "0x91A7...50DE" },
    ],
  },
  {
    id: 1,
    key: "team",
    title: "Private Team Bonus Pool",
    meta: "Date unlock · Quiet private edits",
    desc: "Lock a real bonus pool onchain so the team knows it is funded, while keeping individual performance shares confidential.",
    amountMicro: 25_000_000_000n,
    weightsBps: [4500, 3000, 2500, 0],
    slots: [
      { label: "Lead Engineer", addr: "0xA14E...77C3" },
      { label: "Product Designer", addr: "0xB821...05F9" },
      { label: "Growth Lead", addr: "0xC990...3E12" },
      { label: "Reserve Slot", addr: "0xD045...8B21" },
    ],
    guardians: [
      { label: "Co-Founder A", role: "Guardian 1", addr: "0x11B2...4C9A" },
      { label: "Co-Founder B", role: "Guardian 2", addr: "0x22C3...8D0E" },
      { label: "Board Observer", role: "Guardian 3", addr: "0x33D4...2F1B" },
    ],
  },
  {
    id: 2,
    key: "syndicate",
    title: "Discreet Tuition & Syndicate Split",
    meta: "Semester date or 2-of-3 unlock",
    desc: "Set aside tuition, rent, or creator-team deal revenue where each recipient verifies only their own sealed payout.",
    amountMicro: 8_000_000_000n,
    weightsBps: [5000, 3500, 1500, 0],
    slots: [
      { label: "Tuition Fund", addr: "0x44E5...91A2" },
      { label: "Rent Escrow", addr: "0x55F6...38B7" },
      { label: "Family Support", addr: "0x66A7...74C8" },
      { label: "Reserve Slot", addr: "0x77B8...12D9" },
    ],
    guardians: [
      { label: "Parent", role: "Guardian 1", addr: "0x88C9...63E4" },
      { label: "Older Sibling", role: "Guardian 2", addr: "0x99DA...04F5" },
      { label: "Advisor", role: "Guardian 3", addr: "0xAAEB...55A6" },
    ],
  },
];

let handleSeq = 1;

export async function makeCipherHandle(label, valueStr) {
  const raw = new TextEncoder().encode(`silentwill:${handleSeq++}:${label}:${valueStr}:${Date.now()}`);
  if (globalThis.crypto && globalThis.crypto.subtle) {
    const buf = await globalThis.crypto.subtle.digest("SHA-256", raw);
    const bytes = new Uint8Array(buf);
    return "0x" + Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  }
  let acc = 2166136261;
  for (const b of raw) acc = Math.imul(acc ^ b, 16777619) >>> 0;
  return "0x" + acc.toString(16).padStart(8, "0").repeat(8);
}

export function shortHex(hex, left = 6, right = 4) {
  if (!hex || hex.length <= left + right + 3) return hex || "0x0000...0000";
  return `${hex.slice(0, left)}...${hex.slice(-right)}`;
}

export function formatMicroUSDC(microBigInt, { decimals = 2 } = {}) {
  const negative = microBigInt < 0n;
  const abs = negative ? -microBigInt : microBigInt;
  const whole = abs / 1_000_000n;
  const frac = abs % 1_000_000n;
  const fracStr = frac.toString().padStart(6, "0");
  const showAll = frac % 10_000n !== 0n;
  const renderedFrac = showAll ? fracStr : fracStr.slice(0, decimals);
  return `${negative ? "-" : ""}$${whole.toLocaleString("en-US")}.${renderedFrac}`;
}

export function parseDollarInputToMicro(raw) {
  const clean = String(raw || "").replace(/[^0-9.]/g, "");
  if (!clean) return 0n;
  const [wPart, fPart = ""] = clean.split(".");
  const whole = BigInt(wPart || "0");
  const frac = BigInt((fPart + "000000").slice(0, 6));
  return whole * 1_000_000n + frac;
}

export function computeExactShares(principalMicro, weightsBps) {
  const shares = [0n, 0n, 0n, 0n];
  let sum123 = 0n;
  for (let i = 1; i < 4; i++) {
    shares[i] = (principalMicro * BigInt(weightsBps[i])) / BigInt(TOTAL_BPS);
    sum123 += shares[i];
  }
  shares[0] = principalMicro - sum123;
  return shares;
}

export function isWeightsSumValid(weightsBps) {
  const allBounded = weightsBps.every((w) => Number.isFinite(w) && w >= 0 && w <= TOTAL_BPS);
  const sum = weightsBps.reduce((a, b) => a + b, 0);
  return { valid: allBounded && sum === TOTAL_BPS, sum };
}

export async function createInitialState(presetIndex = 0) {
  const p = PRESETS[presetIndex] || PRESETS[0];
  const principalHandle = await makeCipherHandle("principal", p.amountMicro.toString());
  const weightHandles = await Promise.all(
    p.weightsBps.map((w, i) => makeCipherHandle(`w${i}`, String(w)))
  );
  return {
    presetId: p.id,
    step: 1, // 1: Fund, 2: Silent Sync, 3: Trigger/Veto, 4: Activate, 5: Zero-Masked Claims
    vaultState: "Active", // Active | TriggerPending | Activated | Cancelled
    amountMicro: p.amountMicro,
    funded: false,
    weightsBps: [...p.weightsBps], // committed encrypted weights onchain
    draftWeightsBps: [...p.weightsBps], // live slider preview before syncTrust
    principalHandle,
    weightHandles,
    shareHandles: [null, null, null, null],
    finalSharesMicro: [0n, 0n, 0n, 0n],
    receiptHandles: [null, null, null, null],
    claimed: [false, false, false, false],
    auditorSharedSlot: null,
    syncCount: 1,
    triggerEpoch: 1,
    approvals: [], // guardian indices who approved in current epoch
    vetoSecondsLeft: 0,
    activeRole: "grantor", // public | grantor | slot0 | slot1 | slot2 | slot3 | auditor
    lastCallLabel: "createVault() · 4 slots · 1,148 B",
    lastEventLabel: "VaultCreated(id=1, preset=" + p.id + ")",
    logs: [
      {
        event: "VaultCreated",
        time: "just now",
        detail: `id=1 · fixedSlots=4 · threshold=2/3 · handles=${shortHex(principalHandle, 8, 4)}`,
      },
    ],
  };
}
