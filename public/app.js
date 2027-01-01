import {
  PRESETS,
  SLOT_COLORS,
  TOTAL_BPS,
  computeExactShares,
  createInitialState,
  formatMicroUSDC,
  isWeightsSumValid,
  makeCipherHandle,
  parseDollarInputToMicro,
  shortHex,
} from "./js/fhe-engine.js";
import {
  BSC_TESTNET,
  ZAMA_BSC_TESTNET,
  connectWallet,
  formatTbnb,
  isValidAddress,
  rpcGetCode,
  switchToBscTestnet,
} from "./js/bsc-testnet.js";

import { PROOF_FALLBACK } from "./js/proof-fallback.js";
import {
  BSC_TESTNET_EXPLORER,
  DEFAULT_VAULT_CONTRACT,
  SHARED_DEMO_VAULT_CONTRACT,
  activateLiveVault,
  approveLiveTrigger,
  authorizeVaultOperator,
  claimLiveShare,
  createEncryptedVault,
  decryptClaimableShare,
  decryptLiveVaultState,
  decryptMyCUsdcBalance,
  deploySilentWillVault,
  depositEncryptedToVault,
  fetchLiveVaultState,
  friendlyWalletError,
  isValidLiveAddress,
  mintUsdcMock,
  readLiveBalances,
  resetZamaSession,
  scanMyLiveVaults,
  shieldUsdcToConfidential,
  syncLiveTrust,
  unshieldConfidentialToUsdc,
} from "./js/zama-live.js";

const STEP_META = [
  { num: 1, label: "Lock Money", title: "Lock Money" },
  { num: 2, label: "Secret Split", title: "Secret Split" },
  { num: 3, label: "Emergency", title: "Emergency" },
  { num: 4, label: "Unlock", title: "Unlock" },
  { num: 5, label: "Envelopes", title: "Open Envelopes" },
];

const ROLES = [
  { id: "public", label: "Stranger (Public)" },
  { id: "grantor", label: "Owner (You)" },
  { id: "slot0", label: "Slot 1" },
  { id: "slot1", label: "Slot 2" },
  { id: "slot2", label: "Slot 3 (0% Test)" },
  { id: "slot3", label: "Slot 4" },
  { id: "auditor", label: "Lawyer / Auditor" },
];

let state = await createInitialState(0);
let activeLane = "story";
let vetoTimer = null;
let decryptAnimTimer = null;
let recentToasts = new Map();
let proofData = null;
let autoBalance = true;
let ledgerFilter = "";
let primaryBusy = false;
let skeletonTimer = null;
let storyRecipientCount = 2;
let storyShowZeroSlots = false;
let storyGuardianCount = 3;
let prevWeightHandles = [...state.weightHandles];
let lastDiffLabel = "Initial sealed handles";
let storyCheckinDays = 28;
let storyPreviewAlert = false;
let alertBannerDismissed = false;
let claimProfileTimer = null;
let activeClaimKitPayload = null;
const glideTimers = new WeakMap();

const ACTIVE_CONTRACT_STORAGE_KEY = "silentwill_active_contract_v1";

function getCanonicalSharedContract() {
  const fromProof = String(proofData?.bscTestnet?.vaultAddress || "").trim();
  if (isValidLiveAddress(fromProof)) return fromProof;
  const fromFallback = String(SHARED_DEMO_VAULT_CONTRACT || DEFAULT_VAULT_CONTRACT || "").trim();
  return isValidLiveAddress(fromFallback) ? fromFallback : "";
}

function getSavedContractAddress() {
  try {
    const saved = String(localStorage.getItem(ACTIVE_CONTRACT_STORAGE_KEY) || "").trim();
    return isValidLiveAddress(saved) ? saved : "";
  } catch {
    return "";
  }
}

function saveContractAddress(addr) {
  try {
    if (isValidLiveAddress(addr)) {
      localStorage.setItem(ACTIVE_CONTRACT_STORAGE_KEY, addr.trim());
    } else {
      localStorage.removeItem(ACTIVE_CONTRACT_STORAGE_KEY);
    }
  } catch {
    // Ignore storage restrictions in private browsing
  }
}

// Local-Only Wallet Nickname Address Book (NEVER written to contract, calldata, or Safe Link URLs)
const WALLET_NICKNAMES_KEY = "silentwill_wallet_nicknames_v1";
const STORY_NICKNAMES_KEY = "silentwill_story_nicknames_v1";

function readStorageJson(key) {
  try {
    const raw = localStorage.getItem(key);
    const parsed = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function writeStorageJson(key, obj) {
  try {
    localStorage.setItem(key, JSON.stringify(obj));
  } catch {
    // Ignore storage restrictions in private browsing
  }
}

function sanitizeNickname(raw) {
  return String(raw || "")
    .replace(/[\r\n\t]+/g, " ")
    .trim()
    .slice(0, 32);
}

function getWalletNickname(addr) {
  const s = String(addr || "").trim().toLowerCase();
  if (!/^0x[a-f0-9]{40}$/.test(s)) return "";
  const map = readStorageJson(WALLET_NICKNAMES_KEY);
  return sanitizeNickname(map[s] || "");
}

function setWalletNickname(addr, name) {
  const s = String(addr || "").trim().toLowerCase();
  if (!/^0x[a-f0-9]{40}$/.test(s)) return;
  const map = readStorageJson(WALLET_NICKNAMES_KEY);
  const clean = sanitizeNickname(name);
  if (clean) {
    map[s] = clean;
  } else {
    delete map[s];
  }
  writeStorageJson(WALLET_NICKNAMES_KEY, map);
}

function formatWalletLabel(addr, fallbackLabel) {
  const nick = getWalletNickname(addr);
  const displayName = nick || fallbackLabel;
  return isValidLiveAddress(addr) ? `${displayName} (${shortHex(addr, 6, 4)})` : displayName;
}

function getStorySlotLabel(slotIdx) {
  const p = preset();
  const fallback = p.slots[slotIdx]?.label || `Person ${slotIdx + 1}`;
  const map = readStorageJson(STORY_NICKNAMES_KEY);
  const custom = sanitizeNickname(map[`${state.presetId}:${slotIdx}`] || "");
  return custom || fallback;
}

function setStorySlotNickname(slotIdx, name) {
  const map = readStorageJson(STORY_NICKNAMES_KEY);
  const key = `${state.presetId}:${slotIdx}`;
  const clean = sanitizeNickname(name);
  if (clean) {
    map[key] = clean;
  } else {
    delete map[key];
  }
  writeStorageJson(STORY_NICKNAMES_KEY, map);
}

function decorateDecryptLabel(label, meta) {
  const match = /^Slot (\d+)\s+(.+)$/.exec(String(label || ""));
  if (!match || !meta?.beneficiaries) return String(label || "");
  const slotIdx = Number(match[1]) - 1;
  const addr = meta.beneficiaries[slotIdx] || "";
  const nick = getWalletNickname(addr);
  if (!nick) return String(label || "");
  return `${nick} · Slot ${slotIdx + 1} ${match[2]}`;
}

// Strictly in-memory live BSC Testnet wallet state (wallet addresses are NEVER written to URL, cookies, or localStorage)
const liveState = {
  account: "",
  chainId: 0,
  vaultAddress: getSavedContractAddress() || DEFAULT_VAULT_CONTRACT || "",
  vaultId: "1",
  loadedVaultKey: "",
  vaultMeta: null,
  unlockTimer: null,
  proofTxs: [],
  setupExpanded: false,
  prepAmount: "500",
  recipientCount: 2,
  guardianCount: 0,
  guardianThreshold: 1,
  unlockSeconds: 60,
  vetoSeconds: 30,
  lastBalances: null,
  lastCUsdcHandle: "",
  decryptedCUsdc: null,
  decryptedCUsdcRaw: null,
  claimMode: false,
  showCreatorInClaimMode: false,
  inboxMatches: [],
  notifiedKeys: new Set(),
  scanningInbox: false,
  lastScanAt: 0,
  lastScanTotalVaults: 0,
  lastScanContract: "",
  profileTab: "open",
  profileDecryptedByKey: new Map(),
  profileClaimableByKey: new Map(),
};

const $ = (id) => document.getElementById(id);
const prefersReducedMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

function preset() {
  return PRESETS[state.presetId] || PRESETS[0];
}

function nowClock() {
  return new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

function pushLog(event, detail) {
  state.logs.unshift({ event, time: nowClock(), detail });
  if (state.logs.length > 14) state.logs.pop();
}

// Toast system: auto-dismisses EVERY toast after 4.5s (pauses on hover/focus), dedupes identical active messages
function showToast(message, { isError = false } = {}) {
  const region = $("toast-region");
  if (!region) return;
  const rawMsg = String(message || "").trim();
  if (!rawMsg) return;
  const displayMsg = isError && !rawMsg.startsWith("⚠") ? `⚠ ${rawMsg}` : rawMsg;
  const dedupeKey = `${isError ? "err" : "ok"}:${rawMsg}`;

  const existing = recentToasts.get(dedupeKey);
  if (existing && existing.el.isConnected) {
    existing.count += 1;
    existing.msgEl.textContent = `${displayMsg} (${existing.count})`;
    existing.resetTimer();
    return;
  }

  const el = document.createElement("div");
  el.className = `toast${isError ? " is-error" : ""}`;
  el.setAttribute("role", isError ? "alert" : "status");

  const msgEl = document.createElement("span");
  msgEl.textContent = displayMsg;

  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "toast-close";
  closeBtn.setAttribute("aria-label", "Dismiss notification");
  closeBtn.textContent = "×";

  el.append(msgEl, closeBtn);
  region.appendChild(el);

  const AUTO_DISMISS_MS = 4500;
  let timerId = null;

  const dismiss = () => {
    if (timerId) {
      clearTimeout(timerId);
      timerId = null;
    }
    recentToasts.delete(dedupeKey);
    el.remove();
  };

  const pauseTimer = () => {
    if (timerId) {
      clearTimeout(timerId);
      timerId = null;
    }
  };

  const schedule = () => {
    pauseTimer();
    timerId = setTimeout(dismiss, AUTO_DISMISS_MS);
  };

  closeBtn.addEventListener("click", dismiss);
  el.addEventListener("mouseenter", pauseTimer);
  el.addEventListener("mouseleave", schedule);
  el.addEventListener("focusin", pauseTimer);
  el.addEventListener("focusout", schedule);

  recentToasts.set(dedupeKey, { el, msgEl, count: 1, resetTimer: schedule });
  schedule();
}

// Transition #4: Tab Pill Glide (leading edge moves first, trailing edge catches up)
function moveGlidePill(pill, targetEl, { instant = false } = {}) {
  if (!pill || !targetEl) return;
  const newLeft = targetEl.offsetLeft;
  const newWidth = targetEl.offsetWidth;
  if (newWidth <= 0) return;

  const prevTimer = glideTimers.get(pill);
  if (prevTimer) clearTimeout(prevTimer);

  const hasPrev = pill.dataset.left !== undefined && pill.classList.contains("is-ready");
  const oldLeft = hasPrev ? Number(pill.dataset.left) : newLeft;
  const oldWidth = hasPrev ? Number(pill.dataset.width) : newWidth;

  pill.dataset.left = String(newLeft);
  pill.dataset.width = String(newWidth);

  if (instant || !hasPrev || prefersReducedMotion() || Math.abs(newLeft - oldLeft) < 2) {
    pill.style.transition = "none";
    pill.style.left = `${newLeft}px`;
    pill.style.width = `${newWidth}px`;
    pill.classList.add("is-ready");
    return;
  }

  const movingRight = newLeft > oldLeft;
  const stretch = Math.min(34, Math.max(12, Math.abs(newLeft - oldLeft) * 0.24));

  if (movingRight) {
    // Front (right) edge surges forward first while back edge trails
    const interimLeft = oldLeft + (newLeft - oldLeft) * 0.25;
    const interimWidth = Math.min(newLeft + newWidth - interimLeft, newWidth + stretch);
    pill.style.transition = "left 130ms cubic-bezier(0.2, 0.85, 0.3, 1), width 130ms cubic-bezier(0.2, 0.85, 0.3, 1)";
    pill.style.left = `${interimLeft}px`;
    pill.style.width = `${interimWidth}px`;
  } else {
    // Front (left) edge surges left first while back edge trails
    const oldRight = oldLeft + oldWidth;
    const interimWidth = Math.min(oldRight - newLeft, newWidth + stretch);
    pill.style.transition = "left 130ms cubic-bezier(0.2, 0.85, 0.3, 1), width 130ms cubic-bezier(0.2, 0.85, 0.3, 1)";
    pill.style.left = `${newLeft}px`;
    pill.style.width = `${interimWidth}px`;
  }

  pill.classList.add("is-ready");
  const t = setTimeout(() => {
    pill.style.transition = "left 230ms cubic-bezier(0.16, 1, 0.3, 1), width 230ms cubic-bezier(0.16, 1, 0.3, 1)";
    pill.style.left = `${newLeft}px`;
    pill.style.width = `${newWidth}px`;
  }, 105);
  glideTimers.set(pill, t);
}

function syncAllGlidePills({ instant = false } = {}) {
  const navActive = document.querySelector("#desktop-nav .nav-tab.is-active");
  moveGlidePill($("desktop-nav-pill"), navActive, { instant });
  const mobActive = document.querySelector("#mobile-view-switch .seg-btn.is-active");
  moveGlidePill($("mobile-pane-pill"), mobActive, { instant });
  const roleActive = document.querySelector("#role-strip .role-pill.is-active");
  moveGlidePill($("role-strip-pill"), roleActive, { instant });
}

// Transition #10: Liquid Vault slosh trigger
function triggerLiquidSlosh() {
  const wrap = $("vault-dial-wrap");
  if (!wrap || prefersReducedMotion()) return;
  wrap.classList.remove("is-sloshing");
  void wrap.offsetWidth;
  wrap.classList.add("is-sloshing");
}

function triggerSyncPulse() {
  const wrap = $("vault-dial-wrap");
  if (wrap) {
    wrap.classList.remove("is-syncing");
    void wrap.offsetWidth;
    wrap.classList.add("is-syncing");
  }
  const receiptRow = $("pub-receipt-row");
  if (receiptRow && !prefersReducedMotion()) {
    receiptRow.classList.remove("is-receipt-pulse");
    void receiptRow.offsetWidth;
    receiptRow.classList.add("is-receipt-pulse");
  }
  triggerLiquidSlosh();
}

// Transition #5: Skeleton Handoff (shimmer dissolves seamlessly into live ACL data)
function triggerSkeletonHandoff(onReady) {
  const card = $("private-lens-card");
  if (!card || prefersReducedMotion()) {
    onReady();
    return;
  }
  if (skeletonTimer) clearTimeout(skeletonTimer);
  card.classList.add("is-handoff");
  skeletonTimer = setTimeout(() => {
    onReady();
    requestAnimationFrame(() => {
      card.classList.remove("is-handoff");
    });
    skeletonTimer = null;
  }, 160);
}

// Fast 240ms cipher-scramble decryption reveal when switching role perspective
function animateDecryptText(el, finalText, isDenied = false) {
  if (decryptAnimTimer) clearInterval(decryptAnimTimer);
  el.classList.toggle("is-denied", isDenied);

  if (prefersReducedMotion() || isDenied) {
    el.textContent = finalText;
    return;
  }

  const chars = "0123456789abcdef";
  let frame = 0;
  const totalFrames = 9;
  decryptAnimTimer = setInterval(() => {
    frame += 1;
    if (frame >= totalFrames) {
      clearInterval(decryptAnimTimer);
      decryptAnimTimer = null;
      el.textContent = finalText;
      return;
    }
    const revealLen = Math.floor((frame / totalFrames) * finalText.length);
    let out = finalText.slice(0, revealLen);
    for (let i = revealLen; i < finalText.length; i++) {
      const ch = finalText[i];
      out += ch === "$" || ch === "," || ch === "." || ch === " " ? ch : chars[(frame * 7 + i * 13) % chars.length];
    }
    el.textContent = out;
  }, 26);
}

// SVG Horological Ticks
function buildDialTicks() {
  const g = $("dial-ticks");
  g.replaceChildren();
  const ns = "http://www.w3.org/2000/svg";
  for (let i = 0; i < 48; i++) {
    const angle = (i / 48) * Math.PI * 2;
    const major = i % 4 === 0;
    const r1 = major ? 136 : 140;
    const r2 = 146;
    const line = document.createElementNS(ns, "line");
    line.setAttribute("x1", (160 + r1 * Math.cos(angle)).toFixed(2));
    line.setAttribute("y1", (160 + r1 * Math.sin(angle)).toFixed(2));
    line.setAttribute("x2", (160 + r2 * Math.cos(angle)).toFixed(2));
    line.setAttribute("y2", (160 + r2 * Math.sin(angle)).toFixed(2));
    line.setAttribute("stroke", major ? "rgba(243,240,234,0.34)" : "rgba(243,240,234,0.12)");
    line.setAttribute("stroke-width", major ? "1.4" : "0.9");
    g.appendChild(line);
  }
}

function renderDial() {
  const wrap = $("vault-dial-wrap");
  wrap.dataset.state = state.vaultState;

  const stateLabels = {
    Active: state.funded ? "LOCKED · SAFE FUNDED" : "READY · ACTIVE",
    TriggerPending: "SAFETY TIMER RUNNING",
    Activated: "UNLOCKED · ENVELOPES READY",
    Cancelled: "CANCELLED · REFUNDED",
  };
  $("dial-state-label").textContent = stateLabels[state.vaultState] || state.vaultState;

  const showPlain = state.activeRole === "grantor" || (state.activeRole === "auditor" && state.auditorSharedSlot !== null);
  $("dial-center-value").textContent = showPlain
    ? formatMicroUSDC(state.amountMicro).replace(/\.00$/, "")
    : "0x····";

  $("dial-sub-label").textContent =
    state.vaultState === "Activated"
      ? "4 sealed envelopes ready"
      : `${state.activeRole === "public" ? "Stranger public view" : "4 hidden slots"} · Round #${state.triggerEpoch}`;

  $("dial-caption-text").textContent =
    state.vaultState === "TriggerPending"
      ? `Safety timer ticking · ${state.vetoSecondsLeft}s left in demo`
      : `Update #${state.syncCount} · identical public footprint`;

  // Transition #10: Liquid Vault fill level inside core circle (r=78 -> y from 238 empty to 82 full)
  const liquidEl = $("dial-liquid-level");
  if (liquidEl) {
    let fillPct = 24;
    if (state.vaultState === "Cancelled") {
      fillPct = 4;
    } else if (state.vaultState === "Activated") {
      const unclaimed = state.claimed.filter((c) => !c).length;
      fillPct = Math.max(8, Math.round(76 * (unclaimed / 4)));
    } else if (state.funded) {
      fillPct = 76;
    }
    const y = Math.round(234 - (fillPct / 100) * 150);
    liquidEl.style.transform = `translateY(${y}px)`;
  }

  // Veto radial countdown arc
  const arc = $("dial-veto-arc");
  const circ = 2 * Math.PI * 118;
  const pct = state.vaultState === "TriggerPending" ? Math.max(0, state.vetoSecondsLeft / 30) : 0;
  arc.style.strokeDashoffset = (circ * (1 - pct)).toFixed(2);

  // 4 live radial allocation arcs (uses draft weights for instant preview!)
  const g = $("dial-alloc-arcs");
  g.replaceChildren();
  const ns = "http://www.w3.org/2000/svg";
  const radius = 102;
  const fullCirc = 2 * Math.PI * radius;
  const sum = Math.max(1, state.draftWeightsBps.reduce((a, b) => a + b, 0));
  const check = isWeightsSumValid(state.draftWeightsBps);
  let offset = 0;

  state.draftWeightsBps.forEach((w, i) => {
    if (w <= 0) return;
    const frac = w / Math.max(TOTAL_BPS, sum);
    const len = Math.max(0, frac * fullCirc - 4);
    const seg = document.createElementNS(ns, "circle");
    seg.setAttribute("cx", "160");
    seg.setAttribute("cy", "160");
    seg.setAttribute("r", String(radius));
    seg.setAttribute("fill", "none");
    seg.setAttribute("stroke", check.valid ? SLOT_COLORS[i] : "#D99B3D");
    seg.setAttribute("stroke-width", "10");
    seg.setAttribute("stroke-dasharray", `${len.toFixed(2)} ${fullCirc.toFixed(2)}`);
    seg.setAttribute("stroke-dashoffset", `${(-offset).toFixed(2)}`);
    seg.setAttribute("stroke-linecap", "butt");
    g.appendChild(seg);
    offset += frac * fullCirc;
  });
}

function renderPresets() {
  const grid = $("preset-grid");
  grid.replaceChildren();
  PRESETS.forEach((p, idx) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `preset-card${state.presetId === idx ? " is-selected" : ""}`;
    btn.setAttribute("role", "radio");
    btn.setAttribute("aria-checked", String(state.presetId === idx));
    btn.id = `preset-${p.key}`;

    const top = document.createElement("div");
    top.className = "preset-top";
    const title = document.createElement("span");
    title.className = "preset-title";
    title.textContent = p.title;
    const dot = document.createElement("span");
    dot.className = "radio-dot";
    dot.setAttribute("aria-hidden", "true");
    top.append(title, dot);

    const desc = document.createElement("p");
    desc.className = "preset-desc";
    desc.textContent = p.desc;

    const meta = document.createElement("span");
    meta.className = "preset-meta";
    meta.textContent = p.meta;

    btn.append(top, desc, meta);
    btn.addEventListener("click", async () => {
      stopVetoTimer();
      state = await createInitialState(idx);
      prevWeightHandles = [...state.weightHandles];
      lastDiffLabel = "Initial sealed handles";
      storyCheckinDays = 28;
      const nonZeroCount = state.draftWeightsBps.filter((w) => w > 0).length;
      storyRecipientCount = Math.max(1, Math.min(4, nonZeroCount || 2));
      storyShowZeroSlots = false;
      $("vault-amount-input").value = (Number(state.amountMicro) / 1_000_000).toString();
      renderAll({ decryptAnim: true });
      showToast(`Loaded "${p.title}" preset`);
    });
    grid.appendChild(btn);
  });
}

function renderStepper() {
  const cur = STEP_META[Math.max(0, Math.min(4, state.step - 1))];
  $("stepper-count").textContent = `Step ${state.step} of 5`;
  $("stepper-title").textContent = cur.title;
  $("stepper-fill").style.width = `${state.step * 20}%`;
  $("stepper-progress").setAttribute("aria-valuenow", String(state.step));
  $("mob-action-step").textContent = `Step ${state.step}/5`;
  $("mob-action-total").textContent = formatMicroUSDC(state.amountMicro);

  const dots = $("step-dots");
  dots.replaceChildren();
  STEP_META.forEach((s) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = `step-dot-btn${s.num < state.step ? " is-done" : ""}${s.num === state.step ? " is-current" : ""}`;
    b.textContent = `${s.num}. ${s.label}`;
    b.setAttribute("role", "tab");
    b.setAttribute("aria-selected", String(s.num === state.step));
    b.addEventListener("click", () => {
      state.step = s.num;
      renderStepper();
      renderPrimaryAction();
    });
    dots.appendChild(b);
  });
}

// Transition #1: Toggle Squash for Auto-Balance 100%
function setAutoBalance(nextOn, { animate = true } = {}) {
  const changed = autoBalance !== nextOn;
  autoBalance = Boolean(nextOn);
  const btn = $("toggle-autobalance");
  if (!btn) return;
  btn.setAttribute("aria-checked", String(autoBalance));
  btn.classList.toggle("is-on", autoBalance);
  if (animate && changed && !prefersReducedMotion()) {
    btn.classList.remove("is-squashing-on", "is-squashing-off");
    void btn.offsetWidth;
    btn.classList.add(autoBalance ? "is-squashing-on" : "is-squashing-off");
  }
}

function rebalanceWeights(changedIdx, nextVal) {
  const clamped = Math.max(0, Math.min(TOTAL_BPS, Math.round(nextVal / 100) * 100));
  const next = [...state.draftWeightsBps];
  if (storyRecipientCount <= 1 && changedIdx === 0) {
    next[0] = TOTAL_BPS;
    next[1] = 0;
    next[2] = 0;
    next[3] = 0;
    state.draftWeightsBps = next;
    return;
  }
  next[changedIdx] = clamped;
  const remainingTarget = TOTAL_BPS - clamped;
  const activePool = [0, 1, 2, 3].filter((idx) => idx < storyRecipientCount || next[idx] > 0);
  const otherIdxs = activePool.filter((idx) => idx !== changedIdx);
  if (otherIdxs.length === 0) {
    next[changedIdx] = TOTAL_BPS;
    state.draftWeightsBps = next;
    return;
  }
  const currentOtherSum = otherIdxs.reduce((acc, idx) => acc + next[idx], 0);

  if (currentOtherSum <= 0) {
    const fallback = otherIdxs[0];
    otherIdxs.forEach((idx) => {
      next[idx] = idx === fallback ? remainingTarget : 0;
    });
  } else {
    let allocated = 0;
    otherIdxs.forEach((idx, pos) => {
      if (pos === otherIdxs.length - 1) {
        next[idx] = Math.max(0, remainingTarget - allocated);
      } else {
        const scaled = Math.round(((next[idx] / currentOtherSum) * remainingTarget) / 100) * 100;
        const capped = Math.max(0, Math.min(remainingTarget - allocated, scaled));
        next[idx] = capped;
        allocated += capped;
      }
    });
    const drift = TOTAL_BPS - next.reduce((a, b) => a + b, 0);
    if (drift !== 0) {
      const adjustIdx = otherIdxs.find((idx) => next[idx] + drift >= 0) ?? otherIdxs[0];
      next[adjustIdx] += drift;
    }
  }
  state.draftWeightsBps = next;
}

function syncAllocationReadouts() {
  const vCheck = isWeightsSumValid(state.draftWeightsBps);
  const liveSumPct = (vCheck.sum / 100).toFixed(2);
  $("alloc-sum-readout").textContent = vCheck.valid ? "100.00% · Valid" : `${liveSumPct}% · Must equal 100%`;
  $("alloc-sum-readout").classList.toggle("is-invalid", !vCheck.valid);
  $("alloc-bar").classList.toggle("is-invalid", !vCheck.valid);

  const est = vCheck.valid ? computeExactShares(state.amountMicro, state.draftWeightsBps) : null;
  state.draftWeightsBps.forEach((wv, idx) => {
    const lbl = $(`slot-pct-${idx}`);
    if (lbl) lbl.textContent = `${(wv / 100).toFixed(1)}%${est ? ` · ${formatMicroUSDC(est[idx])}` : ""}`;
    const inp = $(`slot-range-${idx}`);
    if (inp && Number(inp.value) !== wv) inp.value = String(wv);
  });

  const bEl = $("alloc-bar");
  bEl.replaceChildren();
  const dn = Math.max(TOTAL_BPS, vCheck.sum);
  state.draftWeightsBps.forEach((wv, idx) => {
    if (wv <= 0) return;
    const s = document.createElement("div");
    s.className = "alloc-seg";
    s.style.width = `${(wv / dn) * 100}%`;
    s.style.background = vCheck.valid ? SLOT_COLORS[idx] : "#D99B3D";
    bEl.appendChild(s);
  });

  const vn = $("alloc-validation-note");
  if (!vCheck.valid) {
    const d = (Math.abs(TOTAL_BPS - vCheck.sum) / 100).toFixed(2);
    vn.hidden = false;
    $("alloc-validation-text").textContent =
      vCheck.sum > TOTAL_BPS
        ? `Your split adds up to ${d}% over 100%. Adjust a slider, or tap Save anyway to see SilentWill safely ignore the mistake without leaking anything.`
        : `Your split adds up to ${d}% under 100%. Adjust a slider, or tap Save anyway to see SilentWill safely ignore the mistake without leaking anything.`;
  } else {
    vn.hidden = true;
  }
  renderDial();
}

function renderAllocationUI() {
  const totalStr = formatMicroUSDC(state.amountMicro);
  $("hero-total").textContent = totalStr;
  $("vault-total-upfront").textContent = `Total locked: ${totalStr}`;

  const locked = state.vaultState === "Activated" || state.vaultState === "Cancelled";
  // Sync recipient count pill state
  document.querySelectorAll("[data-story-recipients]").forEach((btn) => {
    btn.classList.toggle("is-active", Number(btn.dataset.storyRecipients) === storyRecipientCount);
    btn.disabled = locked;
  });

  const { valid } = isWeightsSumValid(state.draftWeightsBps);
  const slotsWrap = $("slots-sliders");
  slotsWrap.replaceChildren();
  const p = preset();
  const estShares = valid ? computeExactShares(state.amountMicro, state.draftWeightsBps) : null;
  let hiddenZeroCount = 0;

  p.slots.forEach((slot, i) => {
    const isVisible = i < storyRecipientCount || state.draftWeightsBps[i] > 0 || storyShowZeroSlots;
    if (!isVisible) {
      hiddenZeroCount += 1;
      return;
    }

    const pct = (state.draftWeightsBps[i] / 100).toFixed(1);
    const estText = estShares ? ` · ${formatMicroUSDC(estShares[i])}` : "";

    const row = document.createElement("div");
    row.className = "slot-slider-row";

    const head = document.createElement("div");
    head.className = "slot-slider-head";
    const nameWrap = document.createElement("div");
    nameWrap.className = "slot-name-wrap";
    const swatch = document.createElement("span");
    swatch.className = "slot-swatch";
    swatch.style.background = SLOT_COLORS[i];
    swatch.setAttribute("aria-hidden", "true");
    const nameInput = document.createElement("input");
    nameInput.type = "text";
    nameInput.className = "story-slot-name-input";
    nameInput.value = getStorySlotLabel(i);
    nameInput.placeholder = slot.label;
    nameInput.maxLength = 32;
    nameInput.setAttribute("aria-label", `Slot ${i + 1} local nickname`);
    nameInput.title = "Rename locally (saved in this browser only, never shown on Public Blockchain View)";
    nameInput.addEventListener("input", () => {
      setStorySlotNickname(i, nameInput.value);
      renderRoleStrip({ instantPill: true });
      renderLensPanels();
      renderEnvelopes();
    });
    nameInput.addEventListener("blur", () => {
      nameInput.value = getStorySlotLabel(i);
    });
    nameWrap.append(swatch, nameInput);

    const pctSpan = document.createElement("span");
    pctSpan.className = "slot-pct tabular";
    pctSpan.id = `slot-pct-${i}`;
    pctSpan.textContent = `${pct}%${estText}`;
    head.append(nameWrap, pctSpan);

    const stage = document.createElement("div");
    stage.className = "range-stage";
    const bubble = document.createElement("div");
    bubble.className = "velocity-bubble tabular";
    bubble.id = `slot-bubble-${i}`;
    bubble.setAttribute("aria-hidden", "true");
    bubble.textContent = `${Math.round(state.draftWeightsBps[i] / 100)}%`;

    const range = document.createElement("input");
    range.type = "range";
    range.id = `slot-range-${i}`;
    range.className = "slot-range";
    range.min = "0";
    range.max = "10000";
    range.step = "100";
    range.value = String(state.draftWeightsBps[i]);
    range.disabled = locked;
    stage.append(bubble, range);

    row.append(head, stage);

    // Transition #9: Velocity Tilt floating bubble tracking drag speed
    let lastVal = state.draftWeightsBps[i];
    let lastTs = performance.now();
    let settleTimer = null;

    const positionBubble = (val, tiltDeg = 0, show = true) => {
      const ratio = val / TOTAL_BPS;
      bubble.style.left = `calc(${(ratio * 100).toFixed(2)}% + ${(11 - ratio * 22).toFixed(2)}px)`;
      bubble.textContent = `${Math.round(val / 100)}%`;
      bubble.classList.toggle("is-active", show);
      if (show) {
        const clampedTilt = prefersReducedMotion() ? 0 : Math.max(-18, Math.min(18, tiltDeg));
        bubble.style.transform = `translateX(-50%) translateY(0) scale(1) rotate(${clampedTilt.toFixed(1)}deg)`;
      } else {
        bubble.style.transform = "translateX(-50%) translateY(6px) scale(0.75) rotate(0deg)";
      }
    };

    const hideBubble = () => {
      if (settleTimer) clearTimeout(settleTimer);
      positionBubble(state.draftWeightsBps[i], 0, false);
    };

    range.addEventListener("pointerdown", () => {
      lastVal = Number(range.value);
      lastTs = performance.now();
      positionBubble(lastVal, 0, true);
    });

    range.addEventListener("input", (e) => {
      const nextVal = Number(e.target.value);
      const now = performance.now();
      const dt = Math.max(12, now - lastTs);
      const velocity = (nextVal - lastVal) / dt;
      const tilt = -velocity * 0.55;
      lastVal = nextVal;
      lastTs = now;

      if (autoBalance) {
        rebalanceWeights(i, nextVal);
      } else {
        state.draftWeightsBps[i] = nextVal;
      }

      positionBubble(state.draftWeightsBps[i], tilt, true);
      if (settleTimer) clearTimeout(settleTimer);
      settleTimer = setTimeout(() => {
        if (bubble.classList.contains("is-active")) {
          positionBubble(state.draftWeightsBps[i], 0, true);
        }
      }, 85);

      syncAllocationReadouts();
    });

    range.addEventListener("pointerup", hideBubble);
    range.addEventListener("pointercancel", hideBubble);
    range.addEventListener("blur", hideBubble);

    slotsWrap.appendChild(row);
  });

  const toggleZeroBtn = $("btn-story-toggle-zero");
  if (toggleZeroBtn) {
    const unusedSlots = Math.max(0, 4 - storyRecipientCount);
    if (unusedSlots === 0) {
      toggleZeroBtn.hidden = true;
    } else {
      toggleZeroBtn.hidden = false;
      toggleZeroBtn.textContent = storyShowZeroSlots
        ? `Hide unused 0% slots (${unusedSlots})`
        : `Inspect ${hiddenZeroCount || unusedSlots} unused 0% slots ($0)`;
    }
  }

  syncAllocationReadouts();
}

function storyGuardianThreshold() {
  if (storyGuardianCount <= 0) return 0;
  if (storyGuardianCount === 1) return 1;
  return 2;
}

function renderGuardians() {
  const p = preset();
  const threshold = storyGuardianThreshold();
  document.querySelectorAll("[data-story-guardians]").forEach((btn) => {
    btn.classList.toggle("is-active", Number(btn.dataset.storyGuardians) === storyGuardianCount);
    btn.disabled = state.vaultState !== "Active";
  });

  const boxLabel = $("guardian-box-label");
  const status = $("guardian-status-text");
  const grid = $("guardian-buttons");
  const timerBox = $("story-timer-unlock-box");
  const timerBtn = $("btn-story-timer-unlock");

  if (storyGuardianCount === 0) {
    if (boxLabel) boxLabel.textContent = "Scheduled timer unlock (0 guardians)";
    status.textContent = state.vaultState === "Activated" ? "Unlocked" : "Waiting for timer";
    grid.hidden = true;
    grid.replaceChildren();
    if (timerBox) timerBox.hidden = false;
    if (timerBtn) timerBtn.disabled = state.vaultState !== "Active";
  } else {
    grid.hidden = false;
    if (timerBox) timerBox.hidden = true;
    if (boxLabel) {
      boxLabel.textContent = `Emergency unlock · tap any ${threshold} of ${storyGuardianCount} trusted ${storyGuardianCount === 1 ? "person" : "people"}`;
    }
    status.textContent = `Round #${state.triggerEpoch} · ${state.approvals.length} of ${threshold} agreed`;

    grid.replaceChildren();
    p.guardians.slice(0, storyGuardianCount).forEach((g, idx) => {
      const approved = state.approvals.includes(idx);
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `guardian-btn${approved ? " is-approved" : ""}`;
      btn.disabled = state.vaultState !== "Active" || approved;
      btn.id = `guardian-btn-${idx}`;
      const nameSpan = document.createElement("span");
      nameSpan.textContent = `${approved ? "✓ " : ""}${g.label}`;
      const roleSpan = document.createElement("span");
      roleSpan.className = "guardian-role";
      roleSpan.textContent = approved ? `Agreed (R#${state.triggerEpoch})` : g.role;
      btn.append(nameSpan, roleSpan);
      btn.addEventListener("click", () => handleGuardianApprove(idx));
      grid.appendChild(btn);
    });
  }

  const vetoBar = $("veto-bar");
  vetoBar.hidden = state.vaultState !== "TriggerPending";
  if (state.vaultState === "TriggerPending") {
    $("veto-countdown-text").textContent = `You have ${state.vetoSecondsLeft}s to cancel this unlock (demo for a 3-day safety window).`;
  }
}

function renderPrimaryAction() {
  const btn = $("btn-primary-action");
  const btnLabel = $("btn-primary-label");
  const mob = $("btn-mobile-primary");
  const hint = $("primary-action-hint");
  const cancelBtn = $("btn-cancel-reclaim");
  const cancelLabel = $("cancel-hold-label");
  const cancelHint = $("cancel-hint");

  let label = "Lock Safely";
  let mobLabel = "Lock Safely";
  let disabled = false;
  let reason = "";
  const needed = storyGuardianThreshold();

  if (state.vaultState === "Cancelled") {
    label = "Safe Cancelled, Start Over";
    mobLabel = "Start Over";
    reason = "All simulated funds returned to you. Tap to try another setup.";
  } else if (state.vaultState === "Activated") {
    const allClaimed = state.claimed.every(Boolean);
    label = allClaimed ? "All 4 Envelopes Opened" : "Open Next Sealed Envelope";
    mobLabel = allClaimed ? "All Opened" : "Open Envelope";
    disabled = allClaimed;
    reason = allClaimed
      ? "Every penny paid out with exact math and zero leftover dust."
      : "Even a 0% person opens a real sealed envelope so nobody can tell.";
  } else if (state.vaultState === "TriggerPending") {
    label = "Safety Timer Running...";
    mobLabel = `Timer (${state.vetoSecondsLeft}s)`;
    disabled = true;
    reason = "Tap Skip Timer & Unlock Now above, or I'm Fine to stop the alarm.";
  } else if (!state.funded) {
    label = `Lock ${formatMicroUSDC(state.amountMicro)} Safely`;
    mobLabel = "Lock Safely";
    reason = "Seals your simulated balance and all 4 percentages inside the safe.";
  } else if (state.step === 2) {
    label = "Save Secret Split Privately";
    mobLabel = "Save Split";
    reason = "Saves your new slider split. Publicly, it looks identical to a normal check-in.";
  } else if (needed === 0) {
    label = "Save Secret Split Privately";
    mobLabel = "Save Split";
    reason = "Tap Simulate Unlock Timer Reached above to test timer unlock, or save a new split.";
  } else if (state.step >= 3 && state.approvals.length < needed) {
    label = "Save Secret Split Privately";
    mobLabel = "Save Split";
    reason = `Tap any ${needed} of ${storyGuardianCount} trusted ${storyGuardianCount === 1 ? "person" : "people"} above to test an emergency unlock.`;
  } else {
    label = "Save Secret Split Privately";
    mobLabel = "Save Split";
    reason = `Tap ${needed} trusted ${needed === 1 ? "person" : "people"} above to unlock, or test an invalid 105% mistake.`;
  }

  if (btnLabel) btnLabel.textContent = label;
  btn.disabled = disabled || primaryBusy;
  mob.textContent = mobLabel;
  mob.disabled = disabled || primaryBusy;
  hint.textContent = reason;

  const canCancel = state.vaultState === "Active" || state.vaultState === "TriggerPending";
  cancelBtn.disabled = !canCancel;
  if (cancelLabel) cancelLabel.textContent = canCancel ? "Hold to Cancel & Reclaim" : "Cancel Unavailable";
  cancelHint.textContent = canCancel
    ? "Press & hold 1s · releases cleanly if let go early."
    : "Disabled once the safe is unlocked or cancelled.";
}

function renderRoleStrip({ instantPill = false } = {}) {
  const strip = $("role-strip");
  const p = preset();
  let glidePill = $("role-strip-pill");

  // Reuse existing buttons when count matches so glide pill animates seamlessly!
  const existingBtns = strip.querySelectorAll(".role-pill");
  if (existingBtns.length !== ROLES.length) {
    strip.replaceChildren();
    glidePill = document.createElement("span");
    glidePill.className = "glide-pill";
    glidePill.id = "role-strip-pill";
    glidePill.setAttribute("aria-hidden", "true");
    strip.appendChild(glidePill);

    ROLES.forEach((r) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.role = "tab";
      btn.dataset.roleId = r.id;
      btn.className = "role-pill";
      btn.addEventListener("click", () => {
        if (state.activeRole === r.id) return;
        state.activeRole = r.id;
        renderRoleStrip();
        triggerSkeletonHandoff(() => {
          renderLensPanels({ decryptAnim: true });
          renderEnvelopes();
          renderDial();
        });
      });
      strip.appendChild(btn);
    });
  }

  let activeBtn = null;
  strip.querySelectorAll(".role-pill").forEach((btn, idx) => {
    const r = ROLES[idx];
    const label = r.id.startsWith("slot") ? getStorySlotLabel(Number(r.id.slice(4))).split(" ")[0] : r.label;
    const isActive = state.activeRole === r.id;
    btn.textContent = label;
    btn.classList.toggle("is-active", isActive);
    btn.setAttribute("aria-selected", String(isActive));
    if (isActive) activeBtn = btn;
  });

  requestAnimationFrame(() => {
    moveGlidePill($("role-strip-pill"), activeBtn, { instant: instantPill });
  });
}

function renderCiphertextDiff({ animate = false } = {}) {
  const list = $("pub-ciphertext-diff");
  const caption = $("pub-diff-caption");
  if (!list) return;
  if (caption) caption.textContent = lastDiffLabel;
  list.replaceChildren();

  const handles = state.weightHandles || [];
  handles.forEach((handle, i) => {
    const prev = prevWeightHandles[i] || handle;
    const changed = prev !== handle;

    const row = document.createElement("div");
    row.className = "cipher-diff-row";
    if (animate && changed && !prefersReducedMotion()) {
      row.classList.add("is-rerandomized");
    }

    const slot = document.createElement("span");
    slot.className = "cipher-diff-slot";
    slot.textContent = `Slot ${i + 1}`;

    const hexWrap = document.createElement("span");
    hexWrap.className = "cipher-diff-hex tabular";
    if (changed) {
      const oldSpan = document.createElement("span");
      oldSpan.className = "mono-dim";
      oldSpan.textContent = shortHex(prev, 6, 4);
      const arrow = document.createElement("span");
      arrow.className = "cipher-diff-arrow";
      arrow.textContent = "->";
      const newSpan = document.createElement("span");
      newSpan.textContent = shortHex(handle, 6, 4);
      hexWrap.append(oldSpan, arrow, newSpan);
    } else {
      hexWrap.textContent = shortHex(handle, 6, 4);
    }

    row.append(slot, hexWrap);
    if (changed) {
      const badge = document.createElement("span");
      badge.className = "cipher-diff-badge";
      badge.textContent = "re-randomized";
      row.appendChild(badge);
    }
    list.appendChild(row);
  });
}

function renderLensPanels({ decryptAnim = false, diffPulse = false } = {}) {
  // Public BscScan observer panel (strictly anonymous: never shows local custom nicknames)
  const pubBtn = $("pub-principal-handle");
  pubBtn.textContent = shortHex(state.principalHandle, 8, 6);
  pubBtn.dataset.copy = state.principalHandle;
  $("pub-last-call").textContent = state.lastCallLabel;
  $("pub-last-event").textContent = state.lastEventLabel;
  renderCiphertextDiff({ animate: diffPulse });

  // Private ACL view panel
  const eyebrow = $("priv-lens-eyebrow");
  const title = $("private-lens-title");
  const dLabel = $("priv-decrypt-label");
  const dVal = $("priv-decrypt-value");
  const dNote = $("priv-decrypt-note");
  const list = $("priv-slot-details");
  const audRow = $("auditor-action-row");
  list.replaceChildren();
  audRow.hidden = true;

  const appendKvRow = (kText, vText, vClass) => {
    const row = document.createElement("div");
    row.className = "kv-row";
    const key = document.createElement("span");
    key.className = "kv-key";
    key.textContent = kText;
    const val = document.createElement("span");
    val.className = vClass;
    val.textContent = vText;
    row.append(key, val);
    list.appendChild(row);
  };

  let valueText = "";
  let denied = false;

  if (state.activeRole === "public") {
    eyebrow.textContent = "Access Blocked";
    title.textContent = "Stranger (Public)";
    dLabel.textContent = "If a stranger tries to peek";
    valueText = "HIDDEN · Only scrambled code";
    denied = true;
    dNote.textContent = "Anyone on the internet can see that a safe exists, never how much money is inside or who gets what percentage.";
  } else if (state.activeRole === "grantor") {
    eyebrow.textContent = "Unlocked · Safe Owner";
    title.textContent = "Owner (You)";
    dLabel.textContent = "Your Private Safe Balance";
    valueText = state.vaultState === "Cancelled" ? "$0.00 (Refunded)" : formatMicroUSDC(state.amountMicro);
    dNote.textContent = "Only you can see all 4 percentages and make quiet edits anytime.";
    state.weightsBps.forEach((w, i) => {
      appendKvRow(getStorySlotLabel(i), `${(w / 100).toFixed(2)}%`, "kv-val tabular");
    });
  } else if (state.activeRole === "auditor") {
    eyebrow.textContent = "One-Receipt Proof";
    title.textContent = "Lawyer / Auditor";
    if (state.auditorSharedSlot === null) {
      dLabel.textContent = "Shared Receipt";
      valueText = "No receipt shared yet";
      denied = true;
      dNote.textContent = "Open an envelope first, tap that person's name above, then tap \"Share Only My Receipt With Auditor\".";
    } else {
      const s = state.auditorSharedSlot;
      dLabel.textContent = `Receipt Shared · ${getStorySlotLabel(s)}`;
      valueText = formatMicroUSDC(state.finalSharesMicro[s]);
      dNote.textContent = "The lawyer sees ONLY this single payout receipt. Everyone else's payout stays locked.";
      appendKvRow("Other 3 People", "HIDDEN (Blocked)", "kv-val mono-dim");
    }
  } else {
    const slotIdx = Number(state.activeRole.slice(4));
    eyebrow.textContent = `Private View · Slot ${slotIdx + 1}`;
    title.textContent = getStorySlotLabel(slotIdx);
    if (state.vaultState !== "Activated") {
      dLabel.textContent = "Before Emergency Unlock";
      valueText = "LOCKED · Waits until safe unlocks";
      denied = true;
      dNote.textContent = "Nobody can peek at their percentage, or tell if you quietly lowered it to 0%, while the safe is still active.";
    } else {
      dLabel.textContent = state.claimed[slotIdx] ? "Your Private Payout" : "Ready in Your Envelope";
      valueText = formatMicroUSDC(state.finalSharesMicro[slotIdx]);
      dNote.textContent =
        state.finalSharesMicro[slotIdx] === 0n
          ? "Quietly set to $0.00. Publicly it still looked like a real claim so nobody else gets embarrassed or starts drama."
          : "Only this person can see their payout. The other 3 envelopes stay locked.";
      if (state.claimed[slotIdx]) {
        audRow.hidden = false;
        $("btn-share-auditor").textContent =
          state.auditorSharedSlot === slotIdx
            ? "Receipt Shared With Auditor ✓"
            : "Share Only My Receipt With Auditor";
      }
      appendKvRow("Other 3 Envelopes", "HIDDEN (Blocked)", "kv-val mono-dim");
    }
  }

  if (decryptAnim) {
    animateDecryptText(dVal, valueText, denied);
  } else {
    dVal.classList.toggle("is-denied", denied);
    dVal.textContent = valueText;
  }
}

function renderRolesAndLenses({ decryptAnim = false, instantPill = false, diffPulse = false } = {}) {
  renderRoleStrip({ instantPill });
  renderLensPanels({ decryptAnim, diffPulse });
}

function renderStorySafetyBar() {
  const dueEl = $("story-checkin-due");
  const checkBtn = $("btn-story-checkin");
  if (dueEl) {
    if (state.vaultState === "Cancelled") {
      dueEl.textContent = "Safe cancelled (refunded)";
    } else if (state.vaultState === "Activated") {
      dueEl.textContent = "Unlocked · ready for private claims";
    } else {
      dueEl.textContent = `Next check-in due in ${storyCheckinDays} days`;
    }
  }
  if (checkBtn) {
    checkBtn.disabled = state.vaultState === "Activated" || state.vaultState === "Cancelled";
  }
}

function renderEnvelopes(justOpenedIdx = -1) {
  const grid = $("envelopes-grid");
  grid.replaceChildren();
  const p = preset();
  const showAll = state.activeRole === "grantor";

  p.slots.forEach((slot, i) => {
    const claimed = state.claimed[i];
    const isOwnRole = state.activeRole === `slot${i}`;
    const canSeePlain = claimed && (isOwnRole || showAll || state.auditorSharedSlot === i);
    const val = state.finalSharesMicro[i];

    const card = document.createElement("div");
    card.className = `envelope-card${claimed ? " is-claimed" : ""}${justOpenedIdx === i ? " just-opened" : ""}`;
    card.style.animationDelay = `${i * 45}ms`;
    const handle = state.receiptHandles[i] || state.shareHandles[i] || state.weightHandles[i];

    const top = document.createElement("div");
    top.className = "envelope-top";
    const envName = document.createElement("span");
    envName.className = "envelope-name";
    envName.textContent = getStorySlotLabel(i);
    const waxSeal = document.createElement("span");
    waxSeal.className = "wax-seal";
    waxSeal.textContent = claimed ? "OPENED" : state.vaultState === "Activated" ? "SEALED" : "LOCKED";
    top.append(envName, waxSeal);

    const handleDiv = document.createElement("div");
    handleDiv.className = "envelope-handle";
    handleDiv.textContent = shortHex(handle, 8, 6);

    const payoutDiv = document.createElement("div");
    payoutDiv.className = `envelope-payout${canSeePlain && val === 0n ? " is-zero" : ""}`;
    payoutDiv.textContent = canSeePlain
      ? `${formatMicroUSDC(val)} ${val === 0n ? "(hidden $0)" : "cUSDC"}`
      : claimed
        ? "Opened · hidden from public"
        : state.vaultState === "Activated"
          ? "Ready to open"
          : "Waits for emergency unlock";

    const claimBtn = document.createElement("button");
    claimBtn.type = "button";
    claimBtn.className = "envelope-claim-btn";
    claimBtn.id = `env-claim-${i}`;
    claimBtn.disabled = state.vaultState !== "Activated" || claimed;
    claimBtn.textContent = claimed ? "Opened ✓" : `Claim & Open Slot ${i + 1}`;
    claimBtn.addEventListener("click", () => handleClaim(i));

    card.append(top, handleDiv, payoutDiv, claimBtn);
    grid.appendChild(card);
  });
}

function renderLedger() {
  const list = $("ledger-list");
  list.replaceChildren();
  const q = ledgerFilter.trim().toLowerCase();
  const visible = q
    ? state.logs.filter(
        (item) => item.event.toLowerCase().includes(q) || item.detail.toLowerCase().includes(q)
      )
    : state.logs;

  $("ledger-count").textContent = q
    ? `${visible.length} of ${state.logs.length} matching`
    : `${state.logs.length} ${state.logs.length === 1 ? "event" : "events"}`;

  if (visible.length === 0) {
    const empty = document.createElement("li");
    empty.className = "ledger-item";
    const detail = document.createElement("div");
    detail.className = "ledger-detail";
    detail.textContent = `No events match "${ledgerFilter.trim()}". Try "TrustSynced" or "ShareClaimed".`;
    empty.appendChild(detail);
    list.appendChild(empty);
    return;
  }

  visible.forEach((item, idx) => {
    const li = document.createElement("li");
    li.className = "ledger-item";
    li.style.animationDelay = `${Math.min(idx, 6) * 35}ms`;

    const top = document.createElement("div");
    top.className = "ledger-top";
    const ev = document.createElement("span");
    ev.className = "ledger-event";
    ev.textContent = item.event;
    const tm = document.createElement("span");
    tm.className = "ledger-time";
    tm.textContent = item.time;
    top.append(ev, tm);

    const det = document.createElement("div");
    det.className = "ledger-detail";
    det.textContent = item.detail;

    li.append(top, det);
    list.appendChild(li);
  });
}

function renderAll({ decryptAnim = false, justOpenedIdx = -1, diffPulse = false } = {}) {
  renderPresets();
  renderStepper();
  renderAllocationUI();
  renderGuardians();
  renderStorySafetyBar();
  renderPrimaryAction();
  renderRolesAndLenses({ decryptAnim, diffPulse });
  renderEnvelopes(justOpenedIdx);
  renderLedger();
  renderDial();
  updateClaimAlertBanner();
  if ($("claim-profile-backdrop") && !$("claim-profile-backdrop").hidden) {
    renderClaimProfile();
  }
}

// Actions
async function handleFund() {
  state.funded = true;
  state.step = 2;
  state.principalHandle = await makeCipherHandle("deposit", state.amountMicro.toString());
  state.lastCallLabel = "deposit(vaultId, encAmt, proof) · 324 B";
  state.lastEventLabel = `VaultFunded(id=1, ts=${Math.floor(Date.now() / 1000)})`;
  pushLog("VaultFunded", `id=1 · handle=${shortHex(state.principalHandle, 8, 4)} · plaintext hidden`);
  triggerSyncPulse();
  renderAll({ decryptAnim: true });
  showToast("Vault funded with encrypted cUSDC");
}

async function handleSyncTrust() {
  const check = isWeightsSumValid(state.draftWeightsBps);
  const changedSplit =
    check.valid && state.weightsBps.some((w, i) => w !== state.draftWeightsBps[i]);
  prevWeightHandles = [...state.weightHandles];
  state.syncCount += 1;
  state.step = Math.max(state.step, 3);

  // Branchless FHE.select simulation: invalid sums keep prior weights with ZERO revert!
  if (check.valid) {
    state.weightsBps = [...state.draftWeightsBps];
    storyCheckinDays = 30;
  } else {
    $("alloc-validation-note").classList.remove("is-shake");
    void $("alloc-validation-note").offsetWidth;
    $("alloc-validation-note").classList.add("is-shake");
  }

  state.weightHandles = await Promise.all(
    state.weightsBps.map((w, i) => makeCipherHandle(`sync${state.syncCount}-w${i}`, String(w)))
  );
  lastDiffLabel = changedSplit
    ? "Silent split edit: identical 4-handle re-randomization"
    : check.valid
      ? "Routine check-in: all 4 handles re-randomized"
      : "Invalid sum no-op: identical 4-handle re-randomization";
  // EXACT same calldata label & event shape whether heartbeat, veto, or silent 30% -> 0% cut!
  state.lastCallLabel = "syncTrust(1, bytes32[4], proof) · 452 B";
  state.lastEventLabel = `TrustSynced(id=1, sync=#${state.syncCount})`;
  pushLog(
    "TrustSynced",
    `id=1 · sync=#${state.syncCount} · 4 slots overwritten · ${check.valid ? "applied" : "branchless no-op (kept prior)"}`
  );
  triggerSyncPulse();
  renderAll({ decryptAnim: true, diffPulse: true });
  showToast(
    check.valid
      ? `Sync #${state.syncCount} complete: identical onchain footprint`
      : "Invalid sum blocked silently (FHE.select kept prior splits)"
  );
}

async function handleStoryCheckIn() {
  if (state.vaultState === "Activated" || state.vaultState === "Cancelled") return;
  prevWeightHandles = [...state.weightHandles];
  state.syncCount += 1;
  state.step = Math.max(state.step, 3);
  storyCheckinDays = 30;
  state.weightHandles = await Promise.all(
    state.weightsBps.map((w, i) => makeCipherHandle(`checkin${state.syncCount}-w${i}`, String(w)))
  );
  lastDiffLabel = "Routine check-in: all 4 handles re-randomized";
  state.lastCallLabel = "syncTrust(1, bytes32[4], proof) · 452 B";
  state.lastEventLabel = `TrustSynced(id=1, sync=#${state.syncCount})`;
  pushLog(
    "TrustSynced",
    `id=1 · sync=#${state.syncCount} · routine check-in · all 4 slots re-randomized`
  );
  triggerSyncPulse();
  renderAll({ decryptAnim: true, diffPulse: true });
  showToast("Checked in via syncTrust(): timer reset to 30 days with identical public receipt");
}

function stopVetoTimer() {
  if (vetoTimer) {
    clearInterval(vetoTimer);
    vetoTimer = null;
  }
}

function handleGuardianApprove(idx) {
  if (state.vaultState !== "Active" || state.approvals.includes(idx)) return;
  const threshold = Math.max(1, storyGuardianThreshold());
  state.approvals.push(idx);
  pushLog(
    "TriggerApprovalRecorded",
    `id=1 · epoch=#${state.triggerEpoch} · approvals=${state.approvals.length}/${threshold}`
  );

  if (state.approvals.length >= threshold) {
    state.vaultState = "TriggerPending";
    state.vetoSecondsLeft = 30;
    state.step = 4;
    state.lastCallLabel = "approveTrigger(1) · threshold reached";
    state.lastEventLabel = `TriggerPendingStarted(id=1, epoch=#${state.triggerEpoch})`;
    pushLog("TriggerPendingStarted", `epoch=#${state.triggerEpoch} · safety veto window open`);
    showToast(`${threshold}-of-${storyGuardianCount} quorum reached: safety veto window started`);

    stopVetoTimer();
    vetoTimer = setInterval(() => {
      if (state.vaultState !== "TriggerPending") return stopVetoTimer();
      state.vetoSecondsLeft -= 1;
      if (state.vetoSecondsLeft <= 0) {
        stopVetoTimer();
        handleActivate();
      } else {
        renderGuardians();
        renderPrimaryAction();
        renderDial();
      }
    }, 1000);
  }
  renderAll();
}

async function handleVeto() {
  stopVetoTimer();
  prevWeightHandles = [...state.weightHandles];
  state.vaultState = "Active";
  state.approvals = [];
  state.vetoSecondsLeft = 0;
  state.triggerEpoch += 1;
  state.syncCount += 1;
  storyCheckinDays = 30;
  state.weightHandles = await Promise.all(
    state.weightsBps.map((w, i) => makeCipherHandle(`veto${state.syncCount}-w${i}`, String(w)))
  );
  lastDiffLabel = "Veto reset: identical 4-handle re-randomization";
  state.lastCallLabel = "syncTrust(1, bytes32[4], proof) · 452 B";
  state.lastEventLabel = `TrustSynced(id=1, sync=#${state.syncCount})`;
  pushLog("TrustSynced", `id=1 · vetoed trigger · epoch reset to #${state.triggerEpoch}`);
  triggerSyncPulse();
  renderAll({ diffPulse: true });
  showToast(`Trigger vetoed: reset to Epoch #${state.triggerEpoch}`);
}

async function handleActivate() {
  stopVetoTimer();
  state.vaultState = "Activated";
  state.step = 5;
  state.finalSharesMicro = computeExactShares(state.amountMicro, state.weightsBps);
  state.shareHandles = await Promise.all(
    state.finalSharesMicro.map((amt, i) => makeCipherHandle(`share-${i}`, amt.toString()))
  );
  state.lastCallLabel = "activateVault(1) · exact zero-dust math";
  state.lastEventLabel = "VaultActivated(id=1)";
  pushLog("VaultActivated", "id=1 · shares sealed with zero-dust rounding on primary slot 1");
  triggerLiquidSlosh();
  renderAll({ decryptAnim: true });
  showToast("Vault activated: 4 sealed claim envelopes ready");
}

async function handleClaim(slotIdx) {
  if (state.vaultState !== "Activated" || state.claimed[slotIdx]) return;
  state.claimed[slotIdx] = true;
  state.activeRole = `slot${slotIdx}`;
  const amt = state.finalSharesMicro[slotIdx];
  state.receiptHandles[slotIdx] = await makeCipherHandle(`receipt-${slotIdx}`, amt.toString());
  state.lastCallLabel = "claim(1) · ERC-7984 ConfidentialTransfer";
  state.lastEventLabel = `ShareClaimed(id=1, slot=${slotIdx})`;
  pushLog(
    "ShareClaimed",
    `id=1 · slot=${slotIdx + 1} · handle=${shortHex(state.receiptHandles[slotIdx], 8, 4)} (even 0% transfers)`
  );
  triggerLiquidSlosh();
  renderAll({ decryptAnim: true, justOpenedIdx: slotIdx });
  showToast(
    amt === 0n
      ? `Slot ${slotIdx + 1} executed identical encrypted transfer (private value: $0.00)`
      : `Slot ${slotIdx + 1} claimed & decrypted privately`
  );
}

async function handleCancel() {
  if (state.vaultState !== "Active" && state.vaultState !== "TriggerPending") return;
  stopVetoTimer();
  state.vaultState = "Cancelled";
  state.lastCallLabel = "cancelAndReclaim(1) · full refund";
  state.lastEventLabel = "VaultCancelled(id=1)";
  pushLog("VaultCancelled", `id=1 · refunded ${formatMicroUSDC(state.amountMicro)} to grantor`);
  triggerLiquidSlosh();
  renderAll({ decryptAnim: true });
  showToast("Vault cancelled and principal refunded");
}

// Transition #6: Button to Progress morph (zero vertical layout shift)
async function runPrimaryWithProgress(taskFn) {
  if (primaryBusy) return;
  const btn = $("btn-primary-action");
  const fill = $("btn-primary-progress-fill");
  const pctEl = $("btn-primary-pct");

  if (!btn || !fill || !pctEl || prefersReducedMotion()) {
    await taskFn();
    return;
  }

  primaryBusy = true;
  btn.classList.remove("is-magnetic-active");
  btn.style.transform = "";
  const lbl = $("btn-primary-label");
  if (lbl) lbl.style.transform = "";
  btn.classList.add("is-progressing");
  fill.style.width = "0%";
  pctEl.textContent = "0%";

  const duration = 420;
  const start = performance.now();
  await new Promise((resolve) => {
    const tick = (now) => {
      const t = Math.min(1, (now - start) / duration);
      const eased = 1 - Math.pow(1 - t, 3);
      const pct = Math.round(eased * 100);
      fill.style.width = `${pct}%`;
      pctEl.textContent = `${pct}%`;
      if (t < 1) {
        requestAnimationFrame(tick);
      } else {
        resolve();
      }
    };
    requestAnimationFrame(tick);
  });

  try {
    await taskFn();
  } finally {
    await new Promise((r) => setTimeout(r, 90));
    btn.classList.remove("is-progressing");
    fill.style.width = "0%";
    pctEl.textContent = "0%";
    primaryBusy = false;
    renderPrimaryAction();
  }
}

async function handlePrimaryButton() {
  if (primaryBusy) return;
  if (state.vaultState === "Cancelled") {
    state = await createInitialState(state.presetId);
    triggerLiquidSlosh();
    renderAll({ decryptAnim: true });
    return;
  }
  if (!state.funded) return runPrimaryWithProgress(handleFund);
  if (state.vaultState === "Active") return runPrimaryWithProgress(handleSyncTrust);
  if (state.vaultState === "Activated") {
    const nextIdx = state.claimed.findIndex((c) => !c);
    if (nextIdx !== -1) return runPrimaryWithProgress(() => handleClaim(nextIdx));
  }
}

// Transition #2: Hold to Confirm (safe destructive cancel; drains back if released early)
function initHoldToConfirm() {
  const btn = $("btn-cancel-reclaim");
  const fill = $("cancel-hold-fill");
  const hint = $("cancel-hint");
  if (!btn || !fill) return;

  const HOLD_MS = 900;
  let rafId = null;
  let startTs = 0;
  let holding = false;

  const stopHold = (completed = false) => {
    if (!holding) return;
    holding = false;
    if (rafId) cancelAnimationFrame(rafId);
    rafId = null;
    btn.classList.remove("is-holding");
    fill.classList.add("is-draining");
    fill.style.transform = "scaleX(0)";
    if (!completed && !btn.disabled && hint) {
      hint.textContent = "Released early: keep holding for 1s to cancel & reclaim.";
    }
  };

  const startHold = (e) => {
    if (btn.disabled || holding) return;
    if (e.type === "keydown" && e.key !== " " && e.key !== "Enter") return;
    if (e.type === "keydown") e.preventDefault();

    holding = true;
    startTs = performance.now();
    btn.classList.add("is-holding");
    fill.classList.remove("is-draining");

    const step = (now) => {
      if (!holding) return;
      const progress = Math.min(1, (now - startTs) / HOLD_MS);
      fill.style.transform = `scaleX(${progress.toFixed(4)})`;
      if (progress >= 1) {
        stopHold(true);
        handleCancel();
      } else {
        rafId = requestAnimationFrame(step);
      }
    };
    rafId = requestAnimationFrame(step);
  };

  btn.addEventListener("pointerdown", startHold);
  btn.addEventListener("pointerup", () => stopHold(false));
  btn.addEventListener("pointerleave", () => stopHold(false));
  btn.addEventListener("pointercancel", () => stopHold(false));
  btn.addEventListener("keydown", startHold);
  btn.addEventListener("keyup", () => stopHold(false));
  btn.addEventListener("blur", () => stopHold(false));
}

// Transition #3: Magnetic Button (subtle cursor lean on desktop fine pointers)
function initMagneticButton() {
  const btn = $("btn-primary-action");
  const label = $("btn-primary-label");
  if (!btn || !label) return;

  const reset = () => {
    btn.classList.remove("is-magnetic-active");
    btn.style.transform = "";
    label.style.transform = "";
  };

  btn.addEventListener("pointermove", (e) => {
    if (e.pointerType !== "mouse" || btn.disabled || primaryBusy || prefersReducedMotion()) return;
    const rect = btn.getBoundingClientRect();
    const dx = e.clientX - (rect.left + rect.width / 2);
    const dy = e.clientY - (rect.top + rect.height / 2);
    const bx = Math.max(-6, Math.min(6, dx * 0.08));
    const by = Math.max(-4, Math.min(4, dy * 0.22));
    const lx = Math.max(-4, Math.min(4, dx * 0.05));
    const ly = Math.max(-3, Math.min(3, dy * 0.12));
    btn.classList.add("is-magnetic-active");
    btn.style.transform = `translate3d(${bx.toFixed(2)}px, ${by.toFixed(2)}px, 0)`;
    label.style.transform = `translate3d(${lx.toFixed(2)}px, ${ly.toFixed(2)}px, 0)`;
  });

  btn.addEventListener("pointerleave", reset);
  btn.addEventListener("pointerdown", reset);
}

// Quick scenario actions (prominent silent-edit button, header Reset, and collapsible Judge Edge-Case Tests)
function initOriginMenu() {
  const trigger = $("btn-vault-menu");
  const menu = $("vault-origin-menu");
  const setOpen = (open) => {
    if (!menu || !trigger) return;
    menu.classList.toggle("is-open", open);
    trigger.setAttribute("aria-expanded", String(open));
  };

  if (trigger && menu) {
    trigger.addEventListener("click", (e) => {
      e.stopPropagation();
      setOpen(!menu.classList.contains("is-open"));
    });
    document.addEventListener("click", (e) => {
      if (!menu.classList.contains("is-open")) return;
      if (!e.target.closest("#origin-menu-wrap")) setOpen(false);
    });
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && menu.classList.contains("is-open")) {
        setOpen(false);
        trigger.focus();
      }
    });
  }

  document.querySelectorAll("[data-menu-action]").forEach((item) => {
    item.addEventListener("click", async () => {
      const action = item.dataset.menuAction;
      setOpen(false);
      if (action === "disinherit") {
        setAutoBalance(false);
        state.draftWeightsBps = [10000, 0, 0, 0];
        renderAllocationUI();
        showToast("Loaded silent 30% → 0% cut. Tap Save Split to seal it privately.");
      } else if (action === "invalid105") {
        setAutoBalance(false);
        state.draftWeightsBps = [6000, 4500, 0, 0];
        renderAllocationUI();
        showToast("Loaded invalid 105% test. Tap Save Split to see branchless no-op.");
      } else if (action === "odddust") {
        $("vault-amount-input").value = "10000.000003";
        state.amountMicro = parseDollarInputToMicro("10000.000003");
        renderAllocationUI();
        $("mob-action-total").textContent = formatMicroUSDC(state.amountMicro);
        showToast("Loaded $10,000.000003 odd-dust conservation test");
      } else if (action === "copy-summary") {
        const summary = `SilentWill Vault | Preset: ${preset().title} | State: ${state.vaultState} | Principal: ${formatMicroUSDC(state.amountMicro)} | Syncs: ${state.syncCount}`;
        try {
          await navigator.clipboard.writeText(summary);
          showToast("Copied vault summary");
        } catch {
          showToast("Copy unavailable in this browser", { isError: true });
        }
      } else if (action === "reset") {
        stopVetoTimer();
        state = await createInitialState(state.presetId);
        prevWeightHandles = [...state.weightHandles];
        lastDiffLabel = "Initial sealed handles";
        storyCheckinDays = 28;
        const nonZeroCount = state.draftWeightsBps.filter((w) => w > 0).length;
        storyRecipientCount = Math.max(1, Math.min(4, nonZeroCount || 2));
        storyShowZeroSlots = false;
        storyGuardianCount = 3;
        $("vault-amount-input").value = (Number(state.amountMicro) / 1_000_000).toString();
        triggerLiquidSlosh();
        renderAll({ decryptAnim: true });
        showToast("Sandbox vault reset");
      }
    });
  });
}

// Transition #8: Search Expand (circular icon unrolls into live ledger filter)
function initLedgerSearch() {
  const wrap = $("ledger-search-wrap");
  const trigger = $("btn-ledger-search");
  const input = $("ledger-search-input");
  const clearBtn = $("btn-ledger-search-clear");
  if (!wrap || !trigger || !input || !clearBtn) return;

  const setExpanded = (expanded) => {
    wrap.classList.toggle("is-expanded", expanded);
    trigger.setAttribute("aria-expanded", String(expanded));
    clearBtn.hidden = !expanded;
    if (expanded) {
      setTimeout(() => input.focus(), 90);
    } else {
      ledgerFilter = "";
      input.value = "";
      renderLedger();
    }
  };

  trigger.addEventListener("click", () => {
    if (wrap.classList.contains("is-expanded")) {
      input.focus();
    } else {
      setExpanded(true);
    }
  });

  input.addEventListener("input", () => {
    ledgerFilter = input.value;
    renderLedger();
  });

  input.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      setExpanded(false);
      trigger.focus();
    }
  });

  clearBtn.addEventListener("click", () => setExpanded(false));
}

// First-Visit 3-Step Blurred Spotlight & Curved Arrow Tour
const GUIDE_STEPS = [
  {
    badge: "Step 1 · Set & Seal",
    title: "Set & Seal Your Inheritance Split",
    body: "Choose a simulated amount, drag your secret inheritance percentages (auto-balanced to 100%), and tap Lock Safely to seal encrypted handles.",
    target: "#btn-primary-action",
    lane: "story",
    mobilePane: "controls",
  },
  {
    badge: "Step 2 · Silent Edit",
    title: "Make a Silent Edit",
    body: "Tap Quietly cut Slot 2 (30% -> 0%) and save. Onchain it emits the exact same TrustSynced receipt and re-randomizes all 4 handles, just like a routine check-in.",
    target: "#btn-quick-disinherit",
    lane: "story",
    mobilePane: "controls",
  },
  {
    badge: "Step 3 · Public vs. Private",
    title: "Compare Public vs. Private Lens",
    body: "Switch roles here to compare the Public Blockchain View (scrambled handles only) against Sealed Envelopes where each beneficiary unlocks only their own share.",
    target: "[data-role-id='public']",
    lane: "story",
    mobilePane: "lenses",
    pill: true,
  },
];

function initOnboardingGuide() {
  const STORAGE_KEY = "silentwill_tutorial_v4_seen";
  const stage = $("spotlight-stage");
  const paneTop = $("spot-pane-top");
  const paneBottom = $("spot-pane-bottom");
  const paneLeft = $("spot-pane-left");
  const paneRight = $("spot-pane-right");
  const ring = $("spotlight-ring");
  const arrowSvg = $("spotlight-arrow-svg");
  const arrowDot = $("spotlight-arrow-dot");
  const arrowPath = $("spotlight-arrow-path");
  const backdrop = $("guide-backdrop");
  const dialog = $("guide-dialog");
  const badgeEl = $("guide-step-badge");
  const titleEl = $("guide-step-title");
  const bodyEl = $("guide-step-body");
  const visualEl = $("guide-visual");
  const counterEl = $("guide-step-counter");
  const dotsEl = $("guide-dots");
  const prevBtn = $("btn-guide-prev");
  const nextBtn = $("btn-guide-next");
  const skipBtn = $("btn-guide-skip");
  const openBtn = $("btn-open-guide");
  if (!backdrop || !stage || !dialog) return;

  let stepIdx = 0;
  let trackRaf = null;
  let activeTarget = null;
  let isOpen = false;

  const stopTracking = () => {
    if (trackRaf) {
      cancelAnimationFrame(trackRaf);
      trackRaf = null;
    }
  };

  const resolveTarget = (item) => {
    if (!item || !item.target) return null;
    const selector = typeof item.target === "function" ? item.target() : item.target;
    return selector ? document.querySelector(selector) : null;
  };

  const setPaneRect = (el, top, left, width, height) => {
    el.style.top = `${Math.max(0, top).toFixed(1)}px`;
    el.style.left = `${Math.max(0, left).toFixed(1)}px`;
    el.style.width = `${Math.max(0, width).toFixed(1)}px`;
    el.style.height = `${Math.max(0, height).toFixed(1)}px`;
  };

  const positionSpotlight = (el, item, { animate = false } = {}) => {
    if (!el || !item) return;
    stage.classList.toggle("is-animating", Boolean(animate && !prefersReducedMotion()));

    const rect = el.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const pad = 8;

    const x = Math.max(4, rect.left - pad);
    const y = Math.max(4, rect.top - pad);
    const right = Math.min(vw - 4, rect.right + pad);
    const bottom = Math.min(vh - 4, rect.bottom + pad);
    const w = Math.max(0, right - x);
    const h = Math.max(0, bottom - y);

    // 4 non-overlapping fixed panes blur everything EXCEPT the spotlighted button
    setPaneRect(paneTop, 0, 0, vw, y);
    setPaneRect(paneBottom, bottom, 0, vw, vh - bottom);
    setPaneRect(paneLeft, y, 0, x, h);
    setPaneRect(paneRight, y, right, vw - right, h);

    ring.style.top = `${y.toFixed(1)}px`;
    ring.style.left = `${x.toFixed(1)}px`;
    ring.style.width = `${w.toFixed(1)}px`;
    ring.style.height = `${h.toFixed(1)}px`;
    ring.style.borderRadius = `${item.pill ? Math.min(28, Math.round(h / 2)) : 14}px`;

    // Measure floating callout card and place cleanly above (preferred) or below the button
    const dw = dialog.offsetWidth || Math.min(350, vw - 24);
    const dh = dialog.offsetHeight || 200;
    const gap = 36;
    const spaceAbove = y - 12;
    const spaceBelow = vh - bottom - 12;

    let calloutTop;
    let placement = "above";
    if (spaceAbove >= dh + gap) {
      calloutTop = y - dh - gap;
      placement = "above";
    } else if (spaceBelow >= dh + gap) {
      calloutTop = bottom + gap;
      placement = "below";
    } else if (spaceAbove >= spaceBelow) {
      calloutTop = Math.max(12, y - dh - 14);
      placement = y - (calloutTop + dh) >= 14 ? "above" : "none";
    } else {
      calloutTop = Math.min(vh - dh - 12, bottom + 14);
      placement = calloutTop - bottom >= 14 ? "below" : "none";
    }

    const calloutLeft = Math.max(12, Math.min(vw - dw - 12, x + w / 2 - dw / 2));
    dialog.style.top = `${calloutTop.toFixed(1)}px`;
    dialog.style.left = `${calloutLeft.toFixed(1)}px`;

    // Draw curved gold SVG connector arrow from ring edge to callout card
    if (placement === "above" && calloutTop + dh <= y - 12) {
      const sx = Math.min(right - 6, Math.max(x + 6, x + w * 0.72));
      const sy = y;
      const ex = Math.min(calloutLeft + dw - 28, Math.max(calloutLeft + 28, calloutLeft + dw * 0.62));
      const ey = calloutTop + dh + 4;
      const cx = sx + (sx < vw - 44 ? 26 : -26);
      const cy = (sy + ey) / 2;
      arrowSvg.style.display = "block";
      arrowDot.setAttribute("cx", sx.toFixed(1));
      arrowDot.setAttribute("cy", sy.toFixed(1));
      arrowPath.setAttribute("d", `M ${sx.toFixed(1)} ${sy.toFixed(1)} Q ${cx.toFixed(1)} ${cy.toFixed(1)} ${ex.toFixed(1)} ${ey.toFixed(1)}`);
    } else if (placement === "below" && calloutTop >= bottom + 12) {
      const sx = Math.min(right - 6, Math.max(x + 6, x + w * 0.68));
      const sy = bottom;
      const ex = Math.min(calloutLeft + dw - 28, Math.max(calloutLeft + 28, calloutLeft + dw * 0.56));
      const ey = calloutTop - 4;
      const cx = sx + (sx < vw - 44 ? 24 : -24);
      const cy = (sy + ey) / 2;
      arrowSvg.style.display = "block";
      arrowDot.setAttribute("cx", sx.toFixed(1));
      arrowDot.setAttribute("cy", sy.toFixed(1));
      arrowPath.setAttribute("d", `M ${sx.toFixed(1)} ${sy.toFixed(1)} Q ${cx.toFixed(1)} ${cy.toFixed(1)} ${ex.toFixed(1)} ${ey.toFixed(1)}`);
    } else {
      arrowSvg.style.display = "none";
    }
  };

  const trackDuringScroll = (el, item) => {
    stopTracking();
    const duration = prefersReducedMotion() ? 60 : 480;
    const start = performance.now();
    const tick = (now) => {
      if (!isOpen || activeTarget !== el) return;
      positionSpotlight(el, item, { animate: false });
      if (now - start < duration) {
        trackRaf = requestAnimationFrame(tick);
      } else {
        trackRaf = null;
      }
    };
    trackRaf = requestAnimationFrame(tick);
  };

  const renderStep = () => {
    stopTracking();
    const item = GUIDE_STEPS[stepIdx];
    const isSpotlight = Boolean(item.target);

    backdrop.classList.toggle("is-spotlight", isSpotlight);
    counterEl.textContent = `Step ${stepIdx + 1} of ${GUIDE_STEPS.length}`;
    titleEl.textContent = item.title;
    bodyEl.textContent = item.body;
    visualEl.replaceChildren();

    if (badgeEl) {
      if (item.badge) {
        badgeEl.hidden = false;
        badgeEl.textContent = item.badge;
      } else {
        badgeEl.hidden = true;
        badgeEl.textContent = "";
      }
    }

    prevBtn.hidden = stepIdx === 0;
    nextBtn.textContent = stepIdx === GUIDE_STEPS.length - 1 ? "Done" : "Next";

    dotsEl.replaceChildren();
    GUIDE_STEPS.forEach((_, idx) => {
      const dot = document.createElement("button");
      dot.type = "button";
      dot.className = `guide-dot${idx === stepIdx ? " is-active" : ""}`;
      dot.setAttribute("role", "tab");
      dot.setAttribute("aria-selected", String(idx === stepIdx));
      dot.setAttribute("aria-label", `Go to step ${idx + 1}`);
      dot.addEventListener("click", () => {
        stepIdx = idx;
        renderStep();
      });
      dotsEl.appendChild(dot);
    });

    if (!isSpotlight) {
      activeTarget = null;
      stage.hidden = true;
      dialog.style.top = "";
      dialog.style.left = "";
      return;
    }

    if (item.lane && activeLane !== item.lane) {
      switchLane(item.lane);
    }
    if (item.mobilePane && window.innerWidth < 1024) {
      switchMobilePane(item.mobilePane);
    }

    requestAnimationFrame(() => {
      const el = resolveTarget(item);
      if (!el) {
        stage.hidden = true;
        activeTarget = null;
        return;
      }
      if (el.closest("#role-strip")) {
        $("role-strip").scrollLeft = 0;
      }
      activeTarget = el;
      stage.hidden = false;

      if (item.fixed) {
        positionSpotlight(el, item, { animate: true });
      } else {
        el.scrollIntoView({
          behavior: prefersReducedMotion() ? "auto" : "smooth",
          block: "center",
        });
        positionSpotlight(el, item, { animate: false });
        trackDuringScroll(el, item);
      }
    });
  };

  const handleViewportUpdate = () => {
    if (!isOpen || !activeTarget) return;
    const item = GUIDE_STEPS[stepIdx];
    if (item && item.target) {
      positionSpotlight(activeTarget, item, { animate: false });
    }
  };

  const closeGuide = () => {
    isOpen = false;
    stopTracking();
    activeTarget = null;
    document.body.classList.remove("is-tour-active");
    stage.hidden = true;
    stage.classList.remove("is-animating");
    backdrop.classList.remove("is-spotlight");
    backdrop.hidden = true;
    dialog.style.top = "";
    dialog.style.left = "";
    if (window.innerWidth < 1024 && activeLane === "story") {
      switchMobilePane("controls");
    }
    try {
      localStorage.setItem(STORAGE_KEY, "1");
    } catch {
      // Ignore storage restrictions in private browsing
    }
  };

  const openGuide = (start = 0) => {
    isOpen = true;
    stepIdx = start;
    document.body.classList.add("is-tour-active");
    backdrop.hidden = false;
    renderStep();
    nextBtn.focus();
  };

  prevBtn.addEventListener("click", () => {
    if (stepIdx > 0) {
      stepIdx -= 1;
      renderStep();
    }
  });

  nextBtn.addEventListener("click", () => {
    if (stepIdx < GUIDE_STEPS.length - 1) {
      stepIdx += 1;
      renderStep();
    } else {
      closeGuide();
    }
  });

  skipBtn.addEventListener("click", closeGuide);
  openBtn?.addEventListener("click", () => openGuide(0));
  backdrop.addEventListener("click", (e) => {
    if (!backdrop.classList.contains("is-spotlight") && e.target === backdrop) {
      closeGuide();
    }
  });

  window.addEventListener("scroll", handleViewportUpdate, { passive: true });
  window.addEventListener("resize", handleViewportUpdate, { passive: true });

  document.addEventListener("keydown", (e) => {
    if (!isOpen) return;
    if (e.key === "Escape") closeGuide();
    if (e.key === "ArrowRight" && stepIdx < GUIDE_STEPS.length - 1) {
      stepIdx += 1;
      renderStep();
    }
    if (e.key === "ArrowLeft" && stepIdx > 0) {
      stepIdx -= 1;
      renderStep();
    }
  });

  // Automatically welcome first-time visitors once (v3 shows blurred single-button spotlight tour)
  let seen = false;
  try {
    seen = localStorage.getItem(STORAGE_KEY) === "1";
  } catch {
    seen = false;
  }
  if (!seen && activeLane === "story") {
    setTimeout(() => openGuide(0), 260);
  }
}

// Stateless-URL Wallet Privacy Guard: strip any wallet/address params from shared links
function sanitizeUrlWalletParams() {
  try {
    const url = new URL(window.location.href);
    const sensitiveKeys = [
      "wallet",
      "address",
      "addr",
      "account",
      "user",
      "connected",
      "signer",
      "role",
      "slot",
      "heir",
      "recipient",
      "amount",
    ];
    let mutated = false;
    for (const key of sensitiveKeys) {
      if (url.searchParams.has(key)) {
        url.searchParams.delete(key);
        mutated = true;
      }
    }
    if (url.searchParams.has("contract") && !isValidLiveAddress(url.searchParams.get("contract"))) {
      url.searchParams.delete("contract");
      mutated = true;
    }
    if (url.searchParams.has("vault") && !/^[1-9]\d*$/.test(String(url.searchParams.get("vault") || "").trim())) {
      url.searchParams.delete("vault");
      mutated = true;
    }
    if (/^#?0x[a-fA-F0-9]{40}$/.test(url.hash)) {
      url.hash = "";
      mutated = true;
    }
    if (mutated) {
      window.history.replaceState({}, document.title, url.pathname + url.search + url.hash);
    }
  } catch {
    // Ignore history API limits
  }
}

function setLiveProgress(id, message) {
  const el = $(id);
  if (!el) return;
  if (!message) {
    el.hidden = true;
    el.textContent = "";
    return;
  }
  el.hidden = false;
  el.textContent = message;
}

function setFheStepper(id, activeIdx = -1) {
  const el = $(id);
  if (!el) return;
  if (activeIdx < 0) {
    el.hidden = true;
    el.querySelectorAll("[data-fhe-step]").forEach((li) => {
      li.classList.remove("is-active", "is-done");
    });
    return;
  }
  el.hidden = false;
  el.querySelectorAll("[data-fhe-step]").forEach((li) => {
    const idx = Number(li.dataset.fheStep);
    li.classList.toggle("is-done", idx < activeIdx);
    li.classList.toggle("is-active", idx === activeIdx);
  });
}

function setHeaderWalletMenuOpen(open) {
  const btn = $("btn-header-wallet");
  const menu = $("header-wallet-menu");
  if (!btn || !menu) return;
  const shouldOpen = Boolean(open && liveState.account);
  menu.hidden = !shouldOpen;
  btn.setAttribute("aria-expanded", String(shouldOpen));
}

function syncHeaderWalletUI() {
  const connected = Boolean(liveState.account);
  const wrongChain = connected && liveState.chainId !== 0 && liveState.chainId !== BSC_TESTNET.chainIdDec;

  const headerBtn = $("btn-header-wallet");
  const headerDot = $("header-wallet-dot");
  const headerLabel = $("header-wallet-label");
  const headerCaret = $("header-wallet-caret");
  if (headerBtn && headerLabel) {
    headerBtn.classList.toggle("is-connected", connected);
    if (headerDot) {
      headerDot.hidden = !connected;
      headerDot.classList.toggle("is-warn", wrongChain);
    }
    if (headerCaret) headerCaret.hidden = !connected;
    headerLabel.textContent = connected ? shortHex(liveState.account, 6, 4) : "Connect Wallet";
    if (!connected) setHeaderWalletMenuOpen(false);
  }

  const netBtn = $("header-network-btn");
  const netLabel = $("header-network-label");
  if (netBtn && netLabel) {
    netBtn.classList.toggle("is-wrong-chain", wrongChain);
    netLabel.textContent = wrongChain ? "Wrong Network" : "BNB Testnet";
  }

  if ($("menu-wallet-full")) {
    $("menu-wallet-full").textContent = connected ? shortHex(liveState.account, 10, 8) : "Not connected";
  }
  if ($("menu-wallet-switch")) {
    $("menu-wallet-switch").hidden = !wrongChain;
  }
  if ($("btn-switch-bsc")) {
    $("btn-switch-bsc").disabled = !connected || !wrongChain;
  }
  if ($("live-connect-box")) $("live-connect-box").hidden = connected;
  if ($("live-connected-setup")) $("live-connected-setup").hidden = !connected;
}

function syncSetupCardUI() {
  const hasWallet = Boolean(liveState.account);
  const hasContract = isValidLiveAddress(liveState.vaultAddress);
  const sharedAddr = getCanonicalSharedContract();
  const isUsingShared =
    hasContract && sharedAddr && liveState.vaultAddress.toLowerCase() === sharedAddr.toLowerCase();
  const bal = liveState.lastBalances;
  const knownEmptyCUsdc = liveState.decryptedCUsdcRaw !== null && liveState.decryptedCUsdcRaw === 0n;
  const hasCUsdc = Boolean(bal && !/^0x0+$/.test(bal.cUsdcHandle) && !knownEmptyCUsdc);
  const isOp = Boolean(bal && bal.isOperator);
  const allReady = hasWallet && hasContract && hasCUsdc && isOp;

  const contractTag = $("live-contract-tag");
  const contractSummary = $("live-contract-summary");
  const useSharedBtn = $("btn-live-use-shared");
  if (contractTag && contractSummary) {
    if (isUsingShared) {
      contractTag.textContent = "Shared Default";
      contractTag.classList.add("is-ready");
      contractSummary.textContent = `Auto-attached shared contract: ${shortHex(liveState.vaultAddress, 8, 6)}. All beneficiaries auto-discover vaults on any browser.`;
    } else if (hasContract) {
      contractTag.textContent = "Attached";
      contractTag.classList.add("is-ready");
      contractSummary.textContent = `Active contract: ${shortHex(liveState.vaultAddress, 8, 6)} (saved for this browser).`;
    } else {
      contractTag.textContent = "Not attached";
      contractTag.classList.remove("is-ready");
      contractSummary.textContent =
        "Attach the shared Chain 97 contract or open Advanced Contract Options below to deploy your own SilentWillVault.";
    }
  }
  if (useSharedBtn) {
    useSharedBtn.hidden = Boolean(isUsingShared);
    useSharedBtn.textContent = sharedAddr
      ? "Use Shared Demo Vault Contract"
      : "Deploy or Attach Contract";
  }

  const opPill = $("live-operator-pill");
  if (opPill) {
    if (hasCUsdc && isOp) {
      opPill.textContent = "Ready";
      opPill.classList.add("is-ready");
    } else if (hasCUsdc && !hasContract) {
      opPill.textContent = "Attach contract";
      opPill.classList.remove("is-ready");
    } else {
      opPill.textContent = "Needs setup";
      opPill.classList.remove("is-ready");
    }
  }

  // Show ONLY ONE active status indicator cleanly (never duplicate or overlap pill + ready bar)
  const statusPill = $("live-setup-status-pill");
  const doneBar = $("live-setup-done-bar");
  const setupBody = $("live-setup-body");
  const doneText = $("live-setup-done-text");
  const toggleBtn = $("btn-live-toggle-setup");

  if (statusPill) {
    statusPill.hidden = allReady;
    statusPill.textContent = hasWallet ? "Almost ready" : "Setup needed";
    statusPill.classList.toggle("is-ok", false);
    statusPill.classList.toggle("is-warn", false);
  }

  if (doneBar && setupBody) {
    if (allReady && !liveState.setupExpanded) {
      doneBar.hidden = false;
      setupBody.hidden = true;
      if (doneText) {
        doneText.textContent = `Ready to create your safe · Test dollars ready (${shortHex(liveState.vaultAddress, 6, 4)})`;
      }
      if (toggleBtn) toggleBtn.textContent = "Manage";
    } else if (allReady && liveState.setupExpanded) {
      doneBar.hidden = false;
      setupBody.hidden = false;
      if (doneText) doneText.textContent = "Ready · Setup controls open";
      if (toggleBtn) toggleBtn.textContent = "Hide";
    } else {
      doneBar.hidden = true;
      setupBody.hidden = false;
    }
  }
}

function clearLiveDecryptedResults() {
  const host = $("live-decrypted-results");
  if (host) {
    host.replaceChildren();
    host.hidden = true;
  }
}

function syncClaimModeLayout() {
  const hideCreator =
    liveState.claimMode &&
    !liveState.showCreatorInClaimMode &&
    !(liveState.vaultMeta && liveState.vaultMeta.viewerIsGrantor);
  if ($("live-step-setup")) $("live-step-setup").hidden = hideCreator;
  if ($("live-step-create")) $("live-step-create").hidden = hideCreator;
  if ($("btn-inbox-show-creator")) $("btn-inbox-show-creator").hidden = !hideCreator;
  if ($("live-manage-title") && liveState.vaultId) {
    $("live-manage-title").textContent = hideCreator
      ? `Vault #${liveState.vaultId}`
      : `3. Vault #${liveState.vaultId}`;
  }
}

function renderLiveInbox() {
  const card = $("live-inbox-card");
  const title = $("live-inbox-title");
  const desc = $("live-inbox-desc");
  const connectWrap = $("live-inbox-connect");
  const rescanBtn = $("btn-inbox-rescan");
  const list = $("live-inbox-list");
  if (!card || !title || !desc || !connectWrap || !rescanBtn || !list) return;

  const shouldShow = liveState.claimMode || liveState.inboxMatches.length > 0;
  card.hidden = !shouldShow;
  if (!shouldShow) {
    syncClaimModeLayout();
    return;
  }

  if (liveState.claimMode && !liveState.account) {
    title.textContent = `Shared Safe · Vault #${liveState.vaultId}`;
    desc.textContent =
      "Opened from a privacy-safe link. Connect your wallet to check your role and unlock or claim.";
    connectWrap.hidden = false;
    rescanBtn.hidden = true;
    list.replaceChildren();
    syncClaimModeLayout();
    return;
  }

  connectWrap.hidden = true;
  rescanBtn.hidden = !isValidLiveAddress(liveState.vaultAddress);
  list.replaceChildren();

  if (liveState.inboxMatches.length > 0) {
    title.textContent = `Your Safes on this Contract (${liveState.inboxMatches.length})`;
    desc.textContent =
      "Detected directly from BNB Testnet for your connected wallet. Percentages and amounts stay encrypted.";

    liveState.inboxMatches.forEach((m) => {
      const row = document.createElement("div");
      row.className = `live-inbox-row${String(m.vaultId) === String(liveState.vaultId) ? " is-active-vault" : ""}`;

      const meta = document.createElement("div");
      meta.className = "live-inbox-meta";
      const heading = document.createElement("strong");
      heading.textContent = `Vault #${m.vaultId}`;

      const roles = [];
      if (m.isOwner) roles.push("Owner");
      if (m.isBeneficiary) roles.push(`Person ${m.slotIndex + 1}`);
      if (m.isGuardian) roles.push("Guardian");
      const sub = document.createElement("span");
      sub.className = "field-help";
      sub.textContent = roles.length ? roles.join(" · ") : "Participant";
      meta.append(heading, sub);

      const actions = document.createElement("div");
      actions.className = "live-inbox-actions";
      const pill = document.createElement("span");
      const toneClass =
        m.tone === "ready"
          ? " is-ready"
          : m.tone === "warn"
            ? " is-warn"
            : m.tone === "done"
              ? " is-ok"
              : "";
      pill.className = `live-pill${toneClass}`;
      pill.textContent = m.statusText;

      const openBtn = document.createElement("button");
      openBtn.type = "button";
      openBtn.className = "secondary-btn";
      openBtn.textContent = "Open";
      openBtn.addEventListener("click", async () => {
        try {
          if ($("live-vault-id")) $("live-vault-id").value = m.vaultId;
          await liveActions?.refreshLiveVaultMeta(m.vaultId);
          renderLiveInbox();
          $("live-step-manage")?.scrollIntoView({ behavior: "smooth", block: "nearest" });
        } catch (err) {
          showToast(friendlyWalletError(err), { isError: true });
        }
      });

      actions.append(pill, openBtn);
      row.append(meta, actions);
      list.appendChild(row);
    });
  } else if (liveState.claimMode) {
    title.textContent = `Shared Safe · Vault #${liveState.vaultId}`;
    desc.textContent =
      "Your connected wallet is viewing as a Public Observer. Private balances and splits remain locked.";
  }

  syncClaimModeLayout();
}

function formatDurationShort(totalSeconds) {
  const sec = Math.max(0, Math.floor(Number(totalSeconds) || 0));
  if (sec < 60) return `${sec}s`;
  if (sec < 3600) {
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return `${m}m ${s}s`;
  }
  const d = Math.floor(sec / 86400);
  const h = Math.floor((sec % 86400) / 3600);
  if (d > 0) return `${d}d ${h}h`;
  const m = Math.floor((sec % 3600) / 60);
  return `${h}h ${m}m`;
}

let profileActionBusy = false;

function formatRelativeScanTime(tsMs) {
  if (!tsMs) return "";
  const diffSec = Math.max(0, Math.floor((Date.now() - tsMs) / 1000));
  if (diffSec < 10) return "just now";
  if (diffSec < 60) return `${diffSec}s ago`;
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m ago`;
  return new Date(tsMs).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

function getLiveProfileMatches() {
  return (liveState.inboxMatches || []).filter((m) => m.isBeneficiary || m.isGuardian || m.isOwner);
}

function getLiveAlertMatches() {
  return (liveState.inboxMatches || []).filter((m) => m.isBeneficiary || m.isGuardian);
}

function roleLabelForMatch(m) {
  const roles = [];
  if (m.isBeneficiary) roles.push("Beneficiary");
  if (m.isGuardian) roles.push("Guardian");
  if (m.isOwner) roles.push("Owner");
  return roles.length ? roles.join(" & ") : "Observer";
}

function statusLabelForMatch(m) {
  if (m.claimed) return "Claimed";
  if (m.stateCode === 2) return "Unlocked";
  if (m.stateCode === 1) return "Safety Timer Running";
  if (m.stateCode === 3) return "Cancelled";
  return "Active";
}

function updateClaimAlertBanner() {
  const banner = $("claim-alert-banner");
  const textEl = $("claim-alert-text");
  const dotEl = $("claim-profile-dot");
  const previewBtn = $("btn-preview-beneficiary-alert");

  if (previewBtn) {
    previewBtn.classList.toggle("is-active", storyPreviewAlert && !liveState.account);
    previewBtn.setAttribute("aria-pressed", String(Boolean(storyPreviewAlert && !liveState.account)));
    previewBtn.textContent =
      storyPreviewAlert && !liveState.account
        ? "Hide Beneficiary Alert Preview"
        : "Preview Beneficiary Alert";
  }

  // Strictly never mix simulated preview banners with a connected live Chain 97 wallet
  if (liveState.account) {
    const alertMatches = getLiveAlertMatches();
    const allLive = getLiveProfileMatches();
    if (dotEl) dotEl.hidden = alertMatches.length === 0;
    if (banner && textEl) {
      if (alertMatches.length > 0) {
        const top = alertMatches[0];
        const extra = alertMatches.length > 1 ? ` (+${alertMatches.length - 1} more)` : "";
        textEl.textContent = `You are listed in Vault #${top.vaultId} (Role: ${roleLabelForMatch(top)})${extra}`;
        banner.hidden = alertBannerDismissed;
      } else {
        banner.hidden = true;
      }
    }
    if (dotEl && alertMatches.length === 0 && allLive.length > 0) {
      dotEl.hidden = true;
    }
    return;
  }

  if (storyPreviewAlert) {
    if (dotEl) dotEl.hidden = false;
    if (banner && textEl) {
      textEl.textContent = `You are listed in Vault #1 (Role: Beneficiary · ${preset().title} Preview)`;
      banner.hidden = alertBannerDismissed;
    }
    return;
  }

  if (dotEl) dotEl.hidden = true;
  if (banner) banner.hidden = true;
}

function stopClaimProfileTimer() {
  if (claimProfileTimer) {
    clearInterval(claimProfileTimer);
    claimProfileTimer = null;
  }
}

function createProfileKvRow(label, value, { locked = false } = {}) {
  const row = document.createElement("div");
  row.className = "kv-row";
  const k = document.createElement("span");
  k.className = "kv-key";
  k.textContent = label;
  const v = document.createElement("span");
  v.className = locked ? "tag-locked" : "kv-val tabular";
  v.textContent = value;
  row.append(k, v);
  return row;
}

function updateClaimProfileScanBanner() {
  const statusEl = $("claim-profile-scan-status");
  const spinnerEl = $("claim-profile-spinner");
  const textEl = $("claim-profile-scan-text");
  const contractEl = $("claim-profile-contract");
  const hasContract = isValidLiveAddress(liveState.vaultAddress);

  if (contractEl) {
    if (hasContract) {
      contractEl.textContent = `Scanning contract: ${shortHex(liveState.vaultAddress, 8, 6)}`;
    } else if (!liveState.account && storyPreviewAlert) {
      contractEl.textContent = "Mode: Story Mode Sandbox Preview (no live wallet)";
    } else {
      contractEl.textContent = "Scanning contract: none attached";
    }
  }

  if (!statusEl || !spinnerEl || !textEl) return;
  if (liveState.scanningInbox) {
    statusEl.hidden = false;
    spinnerEl.hidden = false;
    textEl.textContent = hasContract
      ? `Scanning vaults 1..N on ${shortHex(liveState.vaultAddress, 6, 4)}...`
      : "Scanning Chain 97 vaults...";
    return;
  }

  if (liveState.account && liveState.lastScanAt && isValidLiveAddress(liveState.lastScanContract)) {
    statusEl.hidden = false;
    spinnerEl.hidden = true;
    const total = liveState.lastScanTotalVaults || 0;
    const vaultWord = total === 1 ? "vault" : "vaults";
    textEl.textContent = `Last scanned ${formatRelativeScanTime(liveState.lastScanAt)} · Contract ${shortHex(liveState.lastScanContract, 6, 4)} (${total} ${vaultWord})`;
    return;
  }

  statusEl.hidden = true;
}

function syncClaimProfileTabUI(openCount = 0, claimedCount = 0) {
  const openBtn = $("tab-profile-open");
  const claimedBtn = $("tab-profile-claimed");
  const openCountEl = $("profile-open-count");
  const claimedCountEl = $("profile-claimed-count");
  const isClaimed = liveState.profileTab === "claimed";
  if (openCountEl) openCountEl.textContent = String(openCount);
  if (claimedCountEl) claimedCountEl.textContent = String(claimedCount);
  if (openBtn) {
    openBtn.classList.toggle("is-active", !isClaimed);
    openBtn.setAttribute("aria-selected", String(!isClaimed));
  }
  if (claimedBtn) {
    claimedBtn.classList.toggle("is-active", isClaimed);
    claimedBtn.setAttribute("aria-selected", String(isClaimed));
  }
}

function renderClaimProfile() {
  const list = $("claim-profile-list");
  const walletEl = $("claim-profile-wallet");
  const rescanBtn = $("btn-profile-rescan");
  const altBox = $("profile-alt-contract-wrap");
  const tabsBar = $("claim-profile-tabs");
  if (!list) return;
  list.replaceChildren();
  updateClaimProfileScanBanner();

  const hasWallet = Boolean(liveState.account);
  const hasContract = isValidLiveAddress(liveState.vaultAddress);
  const liveMatches = getLiveProfileMatches();

  if (hasWallet) {
    if (walletEl) walletEl.textContent = `Wallet: ${shortHex(liveState.account, 6, 4)} (Chain ${liveState.chainId || "?"})`;
    if (rescanBtn) {
      rescanBtn.hidden = false;
      rescanBtn.disabled = liveState.scanningInbox;
      rescanBtn.textContent = liveState.scanningInbox ? "Scanning..." : "Scan My Vaults";
    }
    if (altBox) altBox.hidden = false;
  } else if (storyPreviewAlert) {
    if (walletEl) walletEl.textContent = "Sandbox Preview · Beneficiary & Guardian View";
    if (rescanBtn) rescanBtn.hidden = true;
    if (altBox) altBox.hidden = true;
  } else {
    if (walletEl) walletEl.textContent = "Not connected";
    if (rescanBtn) rescanBtn.hidden = true;
    if (altBox) altBox.hidden = false;
  }

  // LIVE WALLET MODE: strictly live onchain results only, NEVER fall back to simulated "(Preview)" vaults!
  if (hasWallet) {
    const openMatches = liveMatches.filter((m) => !(m.isBeneficiary && m.claimed) && m.stateCode !== 3);
    const claimedMatches = liveMatches.filter((m) => (m.isBeneficiary && m.claimed) || m.stateCode === 3);
    if (tabsBar) tabsBar.hidden = false;
    syncClaimProfileTabUI(openMatches.length, claimedMatches.length);

    if (liveState.chainId !== BSC_TESTNET.chainIdDec) {
      const empty = document.createElement("div");
      empty.className = "profile-empty";
      const msg = document.createElement("p");
      msg.className = "field-help";
      msg.textContent = "Switch your wallet to BNB Smart Chain Testnet (Chain ID 97) to scan live vaults.";
      const swBtn = document.createElement("button");
      swBtn.type = "button";
      swBtn.className = "primary-btn";
      swBtn.textContent = "Switch to BNB Testnet";
      swBtn.addEventListener("click", () => {
        $("btn-switch-bsc")?.click();
      });
      empty.append(msg, swBtn);
      list.appendChild(empty);
      return;
    }

    if (liveMatches.length > 0) {
      const activeList = liveState.profileTab === "claimed" ? claimedMatches : openMatches;
      if (activeList.length === 0) {
        const emptyTab = document.createElement("div");
        emptyTab.className = "profile-empty";
        const msg = document.createElement("p");
        msg.className = "field-help";
        const switchBtn = document.createElement("button");
        switchBtn.type = "button";
        switchBtn.className = "secondary-btn";
        if (liveState.profileTab === "open") {
          msg.textContent = "No open claims remaining. All matched vaults have already been claimed or closed.";
          switchBtn.textContent = `View Claimed Vaults (${claimedMatches.length})`;
          switchBtn.addEventListener("click", () => {
            liveState.profileTab = "claimed";
            renderClaimProfile();
          });
        } else {
          msg.textContent = "No claimed vaults yet. Open claims waiting for action are in the Open Claims tab.";
          switchBtn.textContent = `View Open Claims (${openMatches.length})`;
          switchBtn.addEventListener("click", () => {
            liveState.profileTab = "open";
            renderClaimProfile();
          });
        }
        emptyTab.append(msg, switchBtn);
        list.appendChild(emptyTab);
        return;
      }

      const nowSec = Math.floor(Date.now() / 1000);
      activeList.forEach((m) => {
        const card = document.createElement("article");
        card.className = "profile-vault-card";
        const cardKey = `${(m.contractAddress || liveState.vaultAddress).toLowerCase()}:${m.vaultId}`;

        const head = document.createElement("div");
        head.className = "profile-vault-head";
        const title = document.createElement("strong");
        title.textContent = `Vault #${m.vaultId}`;
        const badges = document.createElement("div");
        badges.className = "profile-badges";
        const rolePill = document.createElement("span");
        rolePill.className = "live-pill is-ready";
        rolePill.textContent = roleLabelForMatch(m);
        const statusText = statusLabelForMatch(m);
        const statusPill = document.createElement("span");
        statusPill.className = `live-pill${statusText === "Unlocked" || statusText === "Claimed" ? " is-ok" : statusText === "Safety Timer Running" ? " is-warn" : ""}`;
        statusPill.textContent = statusText;
        badges.append(rolePill, statusPill);
        head.append(title, badges);

        const kv = document.createElement("div");
        kv.className = "kv-list";
        if (m.isBeneficiary && Number.isInteger(m.slotIndex) && m.slotIndex >= 0) {
          const benAddr = m.beneficiaries?.[m.slotIndex] || liveState.account;
          const nick = getWalletNickname(benAddr);
          kv.append(
            createProfileKvRow(
              "Your Slot",
              nick ? `${nick} (Slot ${m.slotIndex + 1})` : `Person ${m.slotIndex + 1} (Slot ${m.slotIndex + 1})`
            )
          );
        }
        if (m.isOwner && Array.isArray(m.beneficiaries)) {
          const namedSlots = m.beneficiaries
            .map((addr, idx) => {
              const nick = getWalletNickname(addr);
              return nick ? `${nick} (Slot ${idx + 1})` : "";
            })
            .filter(Boolean);
          if (namedSlots.length > 0) {
            kv.append(createProfileKvRow("Saved Local Names", namedSlots.join(", ")));
          }
        }
        kv.append(
          createProfileKvRow("Vault Balance", "[ENCRYPTED]", { locked: true }),
          createProfileKvRow(
            "Percentage Split",
            m.claimed
              ? "Claimed (decrypt receipt below)"
              : m.isBeneficiary && m.stateCode === 2
                ? "Unlocked (check claimable amount below)"
                : "[ENCRYPTED]",
            { locked: !m.claimed && !(m.isBeneficiary && m.stateCode === 2) }
          )
        );

        const clockOffset =
          Number.isFinite(m.chainNow) && Number.isFinite(m.scannedAtSec)
            ? m.chainNow - m.scannedAtSec
            : 0;
        const chainNow = nowSec + clockOffset;

        let countdownText = "";
        let liveUnlockReady = Boolean(m.unlockReady);
        if (m.stateCode === 1) {
          const left = Math.max(0, (m.triggerInitiatedAt || 0) + (m.vetoWindow || 0) - chainNow);
          liveUnlockReady = left === 0;
          countdownText =
            left > 0 ? `Veto window ends in ${formatDurationShort(left)}` : "Veto window finished: ready to unlock";
        } else if (m.stateCode === 0 && (m.unlockTime || 0) > 0) {
          const left = Math.max(0, (m.unlockTime || 0) - chainNow);
          liveUnlockReady = left === 0;
          countdownText =
            left > 0 ? `Scheduled unlock in ${formatDurationShort(left)}` : "Unlock timer reached: ready to unlock";
        } else if (m.stateCode === 0 && (m.guardianThreshold || 0) > 0) {
          countdownText = `Guardian approvals: ${m.triggerApprovals || 0}/${m.guardianThreshold}`;
        }
        if (countdownText) {
          kv.append(createProfileKvRow("Unlock / Veto Timer", countdownText));
        }

        const targetVaultAddr = m.contractAddress || liveState.vaultAddress;
        const runInlineAction = async (btn, busyLabel, fn) => {
          profileActionBusy = true;
          const prevLabel = btn.textContent;
          btn.disabled = true;
          btn.textContent = busyLabel;
          try {
            await fn();
          } catch (err) {
            showToast(friendlyWalletError(err), { isError: true });
          } finally {
            profileActionBusy = false;
            btn.disabled = false;
            btn.textContent = prevLabel;
            if ($("claim-profile-backdrop") && !$("claim-profile-backdrop").hidden) {
              renderClaimProfile();
            }
          }
        };

        // Unlocked Beneficiary Pre-Claim Amount Box (strictly shown only after stateCode === 2!)
        const cachedClaimable = liveState.profileClaimableByKey.get(cardKey);
        let claimableBox = null;
        if (m.isBeneficiary && m.stateCode === 2 && !m.claimed) {
          claimableBox = document.createElement("div");
          claimableBox.className = "profile-claimable-box";
          const copyWrap = document.createElement("div");
          const labelSpan = document.createElement("span");
          labelSpan.className = "field-help";
          labelSpan.style.display = "block";
          const amtStrong = document.createElement("strong");
          amtStrong.className = "tabular";
          if (cachedClaimable) {
            labelSpan.textContent = cachedClaimable.unfunded
              ? "Safe unlocked with $0 deposited"
              : cachedClaimable.raw === 0n
                ? "Your unlocked share (0% privacy slot)"
                : "Amount you are about to claim (private cUSDCMock)";
            amtStrong.textContent = `$${cachedClaimable.formatted} cUSDCMock`;
          } else {
            labelSpan.textContent = "Safe Unlocked · Free signature";
            amtStrong.textContent = "Check your exact claimable amount";
          }
          copyWrap.append(labelSpan, amtStrong);

          const checkBtn = document.createElement("button");
          checkBtn.type = "button";
          checkBtn.className = "ghost-btn";
          checkBtn.textContent = cachedClaimable ? "Refresh Amount" : "Check Claimable Amount";
          checkBtn.addEventListener("click", () =>
            runInlineAction(checkBtn, "Decrypting...", async () => {
              const res = await decryptClaimableShare({
                walletAddress: liveState.account,
                vaultAddress: targetVaultAddr,
                vaultId: m.vaultId,
              });
              liveState.profileClaimableByKey.set(cardKey, res);
              showToast(`Vault #${m.vaultId} claimable share: $${res.formatted} cUSDCMock`);
            })
          );
          claimableBox.append(copyWrap, checkBtn);
        }

        const cachedDecrypted = liveState.profileDecryptedByKey.get(cardKey);
        let decryptedBox = null;
        let unwrapCandidateRaw = 0n;
        let unwrapCandidateFormatted = "";
        if (cachedDecrypted && cachedDecrypted.length > 0) {
          decryptedBox = document.createElement("div");
          decryptedBox.className = "profile-decrypted-box";
          cachedDecrypted.forEach((item) => {
            decryptedBox.appendChild(createProfileKvRow(decorateDecryptLabel(item.label, m), item.display));
            if (m.claimed && /Claimed Receipt|Final Share/i.test(item.label)) {
              try {
                const r = BigInt(item.raw || "0");
                if (r > unwrapCandidateRaw) {
                  unwrapCandidateRaw = r;
                  unwrapCandidateFormatted = String(item.display || "").replace(/\s*cUSDCMock.*$/i, "").trim();
                }
              } catch {
                // Ignore non-bigint raw values
              }
            }
          });
          if (m.claimed && unwrapCandidateRaw > 0n) {
            const note = document.createElement("span");
            note.className = "field-help";
            note.textContent =
              "Claimed tokens are already in your wallet as private cUSDCMock. Tap Unwrap below to convert them into plain USDCMock visible in MetaMask.";
            decryptedBox.appendChild(note);
          }
        }

        const actions = document.createElement("div");
        actions.className = "profile-vault-actions";

        // Active (Locked): Guardian approve emergency unlock
        if (m.isGuardian && m.stateCode === 0 && (m.guardianThreshold || 0) > 0) {
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = "secondary-btn";
          btn.textContent = "Approve Emergency Unlock";
          btn.addEventListener("click", () =>
            runInlineAction(btn, "Approving...", async () => {
              const res = await approveLiveTrigger({
                walletAddress: liveState.account,
                vaultAddress: targetVaultAddr,
                vaultId: m.vaultId,
              });
              liveActions?.pushLiveProof?.(`approveTrigger #${m.vaultId}`, res.txHash, "Guardian quorum vote");
              showToast(`Guardian approval recorded on Vault #${m.vaultId}`);
              await refreshMyVaultInbox({ silent: true });
            })
          );
          actions.appendChild(btn);
        }

        // Ready to Unlock (timer or veto window finished)
        if (liveUnlockReady && (m.stateCode === 0 || m.stateCode === 1)) {
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = "primary-btn";
          btn.textContent = "Unlock Safe Now";
          btn.addEventListener("click", () =>
            runInlineAction(btn, "Unlocking...", async () => {
              const res = await activateLiveVault({
                walletAddress: liveState.account,
                vaultAddress: targetVaultAddr,
                vaultId: m.vaultId,
              });
              liveActions?.pushLiveProof?.(`activateVault #${m.vaultId}`, res.txHash, "Homomorphic shares finalized");
              showToast(`Vault #${m.vaultId} unlocked! Claims are ready.`);
              await refreshMyVaultInbox({ silent: true });
            })
          );
          actions.appendChild(btn);
        }

        // Unlocked: direct prominent Claim My Private Share button right on the card
        if (m.isBeneficiary && m.stateCode === 2 && !m.claimed) {
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = "primary-btn";
          btn.textContent =
            cachedClaimable && cachedClaimable.raw > 0n
              ? `Claim $${cachedClaimable.formatted} cUSDCMock`
              : "Claim My Private Share";
          btn.addEventListener("click", () =>
            runInlineAction(btn, "Claiming...", async () => {
              const res = await claimLiveShare({
                walletAddress: liveState.account,
                vaultAddress: targetVaultAddr,
                vaultId: m.vaultId,
              });
              liveState.decryptedCUsdc = null;
              liveState.decryptedCUsdcRaw = null;
              liveState.lastCUsdcHandle = "";
              liveState.profileDecryptedByKey.delete(cardKey);
              liveState.profileClaimableByKey.delete(cardKey);
              liveActions?.pushLiveProof?.(`claim #${m.vaultId}`, res.txHash, "Zero-masked ERC-7984 transfer");
              await liveActions?.refreshLiveBalances?.();
              await refreshMyVaultInbox({ silent: true });
              showToast(
                `Claimed Vault #${m.vaultId}! Moved to Claimed Vaults tab. Tap Reveal or Unwrap to plain USDCMock.`
              );
            })
          );
          actions.appendChild(btn);
        }

        // Claimed (or Unlocked Beneficiary / Owner): direct inline Reveal My Private Values right on the card
        if ((m.isBeneficiary && (m.claimed || m.stateCode === 2)) || m.isOwner) {
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = m.claimed ? "primary-btn" : "secondary-btn";
          btn.textContent = cachedDecrypted ? "Refresh Private Values" : "Reveal My Private Values";
          btn.addEventListener("click", () =>
            runInlineAction(btn, "Decrypting...", async () => {
              const freshMeta = await fetchLiveVaultState({
                vaultAddress: targetVaultAddr,
                vaultId: m.vaultId,
                viewerAddress: liveState.account,
              });
              const results = await decryptLiveVaultState({
                walletAddress: liveState.account,
                vaultAddress: targetVaultAddr,
                vaultState: freshMeta,
              });
              liveState.profileDecryptedByKey.set(cardKey, results);
              showToast(`Revealed ${results.length} private value(s) on Vault #${m.vaultId}`);
            })
          );
          actions.appendChild(btn);
        }

        // Claimed beneficiary with non-zero revealed receipt: 1-click Unwrap to plain USDCMock
        if (m.isBeneficiary && m.claimed && unwrapCandidateRaw > 0n) {
          const unwrapBtn = document.createElement("button");
          unwrapBtn.type = "button";
          unwrapBtn.className = "secondary-btn";
          unwrapBtn.textContent = `Unwrap $${unwrapCandidateFormatted} to Plain USDCMock`;
          unwrapBtn.addEventListener("click", () =>
            runInlineAction(unwrapBtn, "Unwrapping...", async () => {
              await liveActions?.unwrapCUsdc?.(unwrapCandidateRaw);
            })
          );
          actions.appendChild(unwrapBtn);
        }

        // Open Full Vault link/button
        const openBtn = document.createElement("button");
        openBtn.type = "button";
        openBtn.className = "ghost-btn";
        openBtn.textContent = "Open Full Vault";
        openBtn.addEventListener("click", async () => {
          closeClaimProfile();
          switchLane("testnet");
          if ($("live-vault-id")) $("live-vault-id").value = m.vaultId;
          await liveActions?.refreshLiveVaultMeta(m.vaultId);
          $("live-step-manage")?.scrollIntoView({ behavior: "smooth", block: "nearest" });
        });
        actions.appendChild(openBtn);

        card.append(head, kv);
        if (claimableBox) card.appendChild(claimableBox);
        if (decryptedBox) card.appendChild(decryptedBox);
        card.appendChild(actions);
        list.appendChild(card);
      });
      return;
    }

    // Honest empty state for live connected wallet (zero preview fallback!)
    const empty = document.createElement("div");
    empty.className = "profile-empty";
    const p = document.createElement("p");
    p.className = "field-help";
    p.textContent = hasContract
      ? `No live vaults found for ${shortHex(liveState.account, 6, 4)} on contract ${shortHex(liveState.vaultAddress, 8, 6)}. Paste a different SilentWillVault contract address below to scan it.`
      : "No SilentWillVault contract is attached yet. Paste a deployed Chain 97 SilentWillVault address below to scan your live vaults, or deploy one in BSC Testnet.";
    empty.appendChild(p);
    list.appendChild(empty);
    return;
  }

  // SANDBOX PREVIEW MODE (only when NO live wallet is connected and Preview toggle is ON)
  if (storyPreviewAlert) {
    const p = preset();
    const previewSlotIdx = 1;
    const isClaimed = Boolean(state.claimed[previewSlotIdx]);
    const isClosed = isClaimed || state.vaultState === "Cancelled";
    if (tabsBar) tabsBar.hidden = false;
    syncClaimProfileTabUI(isClosed ? 0 : 1, isClosed ? 1 : 0);

    const showCard =
      (liveState.profileTab === "claimed" && isClosed) ||
      (liveState.profileTab !== "claimed" && !isClosed);
    if (!showCard) {
      const emptyTab = document.createElement("div");
      emptyTab.className = "profile-empty";
      const msg = document.createElement("p");
      msg.className = "field-help";
      msg.textContent =
        liveState.profileTab === "claimed"
          ? "No claimed preview vaults yet. Claim the unlocked vault in Open Claims to watch it move here."
          : "No open claims left in this preview. Check Claimed Vaults to view your claimed receipt.";
      const swBtn = document.createElement("button");
      swBtn.type = "button";
      swBtn.className = "secondary-btn";
      swBtn.textContent = liveState.profileTab === "claimed" ? "View Open Claims (1)" : "View Claimed Vaults (1)";
      swBtn.addEventListener("click", () => {
        liveState.profileTab = liveState.profileTab === "claimed" ? "open" : "claimed";
        renderClaimProfile();
      });
      emptyTab.append(msg, swBtn);
      list.appendChild(emptyTab);
      return;
    }

    const statusLabel = isClaimed
      ? "Claimed"
      : state.vaultState === "Activated"
        ? "Unlocked"
        : state.vaultState === "TriggerPending"
          ? "Safety Timer Running"
          : state.vaultState === "Cancelled"
            ? "Cancelled"
            : "Active";

    const card = document.createElement("article");
    card.className = "profile-vault-card";

    const head = document.createElement("div");
    head.className = "profile-vault-head";
    const title = document.createElement("strong");
    title.textContent = `Vault #1 · ${p.title} (Preview)`;
    const badges = document.createElement("div");
    badges.className = "profile-badges";
    const rolePill = document.createElement("span");
    rolePill.className = "live-pill is-ready";
    rolePill.textContent = `Beneficiary (${getStorySlotLabel(previewSlotIdx)}) & Guardian`;
    const statusPill = document.createElement("span");
    statusPill.className = `live-pill${statusLabel === "Unlocked" || statusLabel === "Claimed" ? " is-ok" : statusLabel === "Safety Timer Running" ? " is-warn" : ""}`;
    statusPill.textContent = statusLabel;
    badges.append(rolePill, statusPill);
    head.append(title, badges);

    const kv = document.createElement("div");
    kv.className = "kv-list";
    kv.append(
      createProfileKvRow("Vault Balance", "[ENCRYPTED]", { locked: true }),
      createProfileKvRow("Percentage Split", isClaimed ? "Claimed (decrypt in Private Lens)" : "[ENCRYPTED]", {
        locked: !isClaimed,
      })
    );

    if (state.vaultState === "TriggerPending") {
      kv.append(createProfileKvRow("Safety Veto Timer", `${state.vetoSecondsLeft}s left before unlock`));
    } else if (state.vaultState === "Active") {
      const thresh = storyGuardianCount === 0 ? 0 : Math.max(1, storyGuardianThreshold());
      kv.append(
        createProfileKvRow(
          "Unlock / Quorum",
          thresh > 0 ? `${state.approvals.length}/${thresh} guardian approvals` : "Timer-only unlock"
        )
      );
    }

    let previewClaimableBox = null;
    if (state.vaultState === "Activated" && !isClaimed) {
      previewClaimableBox = document.createElement("div");
      previewClaimableBox.className = "profile-claimable-box";
      const copyWrap = document.createElement("div");
      const labelSpan = document.createElement("span");
      labelSpan.className = "field-help";
      labelSpan.style.display = "block";
      labelSpan.textContent = "Safe Unlocked · Amount you are about to claim";
      const amtStrong = document.createElement("strong");
      amtStrong.className = "tabular";
      amtStrong.textContent = `${formatUsdc(state.finalShares[previewSlotIdx] || 0n)} cUSDC`;
      copyWrap.append(labelSpan, amtStrong);
      previewClaimableBox.appendChild(copyWrap);
    }

    const actions = document.createElement("div");
    actions.className = "profile-vault-actions";

    if (state.vaultState === "Active") {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "secondary-btn";
      btn.textContent = "Approve Emergency Unlock";
      btn.addEventListener("click", () => {
        if (storyGuardianCount === 0) {
          handleActivate();
        } else {
          const nextIdx = [0, 1, 2].find((idx) => idx < storyGuardianCount && !state.approvals.includes(idx));
          if (nextIdx !== undefined) handleGuardianApprove(nextIdx);
        }
        renderClaimProfile();
      });
      actions.appendChild(btn);
    } else if (state.vaultState === "TriggerPending") {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "primary-btn";
      btn.textContent = "Skip Timer & Unlock Now";
      btn.addEventListener("click", async () => {
        await handleActivate();
        renderClaimProfile();
      });
      actions.appendChild(btn);
    } else if (state.vaultState === "Activated" && !isClaimed) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "primary-btn";
      btn.textContent = `Claim ${formatUsdc(state.finalShares[previewSlotIdx] || 0n)}`;
      btn.addEventListener("click", async () => {
        await handleClaim(previewSlotIdx);
        renderClaimProfile();
      });
      actions.appendChild(btn);
    }

    const revealBtn = document.createElement("button");
    revealBtn.type = "button";
    revealBtn.className = "ghost-btn";
    revealBtn.textContent = "Reveal My Private Values";
    revealBtn.addEventListener("click", () => {
      closeClaimProfile();
      switchLane("story");
      state.activeRole = `slot${previewSlotIdx}`;
      if (window.innerWidth < 1024) switchMobilePane("lenses");
      renderRolesAndLenses({ decryptAnim: true });
      $("private-lens-card")?.scrollIntoView({ behavior: "smooth", block: "center" });
    });
    actions.appendChild(revealBtn);

    card.append(head, kv);
    if (previewClaimableBox) card.appendChild(previewClaimableBox);
    card.appendChild(actions);
    list.appendChild(card);
    return;
  }

  // DISCONNECTED DEFAULT STATE
  if (tabsBar) tabsBar.hidden = true;
  syncClaimProfileTabUI(0, 0);
  const empty = document.createElement("div");
  empty.className = "profile-empty";
  const p = document.createElement("p");
  p.className = "field-help";
  p.textContent =
    "Connect your wallet on BNB Smart Chain Testnet to automatically scan live vaults where you are listed as Owner, Beneficiary, or Guardian.";
  const btnRow = document.createElement("div");
  btnRow.className = "profile-vault-actions";
  const connBtn = document.createElement("button");
  connBtn.type = "button";
  connBtn.className = "primary-btn";
  connBtn.textContent = "Connect Wallet";
  connBtn.addEventListener("click", () => {
    closeClaimProfile();
    liveActions?.handleWalletConnect();
  });
  const prevBtn = document.createElement("button");
  prevBtn.type = "button";
  prevBtn.className = "secondary-btn";
  prevBtn.textContent = "Preview Story Mode Alert";
  prevBtn.addEventListener("click", () => {
    storyPreviewAlert = true;
    alertBannerDismissed = false;
    updateClaimAlertBanner();
    renderClaimProfile();
  });
  btnRow.append(connBtn, prevBtn);
  empty.append(p, btnRow);
  list.appendChild(empty);
}

function openClaimProfile() {
  const backdrop = $("claim-profile-backdrop");
  if (!backdrop) return;
  backdrop.hidden = false;
  renderClaimProfile();
  if (
    liveState.account &&
    liveState.chainId === BSC_TESTNET.chainIdDec &&
    isValidLiveAddress(liveState.vaultAddress) &&
    !liveState.scanningInbox &&
    (!liveState.lastScanAt || Date.now() - liveState.lastScanAt > 20_000)
  ) {
    refreshMyVaultInbox({ silent: true }).catch(() => {});
  }
  stopClaimProfileTimer();
  claimProfileTimer = setInterval(() => {
    if (backdrop.hidden) return stopClaimProfileTimer();
    if (!profileActionBusy) renderClaimProfile();
  }, 1000);
  $("btn-close-claim-profile")?.focus();
}

function closeClaimProfile() {
  stopClaimProfileTimer();
  const backdrop = $("claim-profile-backdrop");
  if (backdrop) backdrop.hidden = true;
}

function openAuditorModal(slotIdx) {
  const backdrop = $("auditor-modal-backdrop");
  const rowsEl = $("auditor-modal-rows");
  if (!backdrop || !rowsEl) return;
  const p = preset();
  const amt = state.finalSharesMicro[slotIdx] || 0n;
  const handle = state.receiptHandles[slotIdx] || state.shareHandles[slotIdx] || state.weightHandles[slotIdx];

  if ($("auditor-modal-slot-label")) {
    $("auditor-modal-slot-label").textContent = `Granted Decrypted Receipt · ${getStorySlotLabel(slotIdx)}`;
  }
  if ($("auditor-modal-amount")) {
    $("auditor-modal-amount").textContent = `${formatMicroUSDC(amt)} cUSDC`;
  }
  if ($("auditor-modal-handle")) {
    $("auditor-modal-handle").textContent = `Receipt Handle: ${shortHex(handle, 10, 8)}`;
  }

  rowsEl.replaceChildren();
  rowsEl.appendChild(
    createProfileKvRow("Vault Principal Total", "[ENCRYPTED / ACCESS DENIED]", { locked: true })
  );
  p.slots.forEach((_, j) => {
    if (j === slotIdx) return;
    rowsEl.appendChild(
      createProfileKvRow(`Slot ${j + 1} · ${getStorySlotLabel(j)}`, "[ENCRYPTED / ACCESS DENIED]", { locked: true })
    );
  });

  backdrop.hidden = false;
  $("btn-close-auditor-modal")?.focus();
}

function closeAuditorModal() {
  const backdrop = $("auditor-modal-backdrop");
  if (backdrop) backdrop.hidden = true;
}

function formatIcsUtc(date) {
  const pad = (n) => String(n).padStart(2, "0");
  return (
    `${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}` +
    `T${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}Z`
  );
}

function triggerFileDownload(filename, content, mimeType) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function buildSafeAppLink({ mode, vaultId, contractAddr }) {
  if (mode === "live" && isValidLiveAddress(contractAddr)) {
    return `${window.location.origin}/app?contract=${contractAddr}&vault=${encodeURIComponent(vaultId)}`;
  }
  return `${window.location.origin}/app`;
}

function downloadCheckInIcs({ mode = "story", vaultId = "1", contractAddr = "", dueDate = null } = {}) {
  const safeVaultId = /^[1-9]\d*$/.test(String(vaultId || "").trim()) ? String(vaultId).trim() : "1";
  const now = new Date();
  const start = dueDate instanceof Date && !Number.isNaN(dueDate.getTime())
    ? dueDate
    : new Date(now.getTime() + Math.max(1, storyCheckinDays) * 86400 * 1000);
  const end = new Date(start.getTime() + 30 * 60 * 1000);
  const safeLink = buildSafeAppLink({ mode, vaultId: safeVaultId, contractAddr });
  const uid = `silentwill-vault-${safeVaultId}-${now.getTime()}@silentwill.local`;
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//SilentWill//CheckIn Reminder//EN",
    "CALSCALE:GREGORIAN",
    "BEGIN:VEVENT",
    `UID:${uid}`,
    `DTSTAMP:${formatIcsUtc(now)}`,
    `DTSTART:${formatIcsUtc(start)}`,
    `DTEND:${formatIcsUtc(end)}`,
    `SUMMARY:SilentWill Heartbeat Check-In (Vault #${safeVaultId})`,
    `DESCRIPTION:Run a 1-click Check In via syncTrust() to reset your SilentWill unlock timer. App link: ${safeLink}. Zero vault balances or splits are stored in this calendar event.`,
    `URL:${safeLink}`,
    "BEGIN:VALARM",
    "TRIGGER:-PT1H",
    "ACTION:DISPLAY",
    `DESCRIPTION:SilentWill Check-In due soon for Vault #${safeVaultId}`,
    "END:VALARM",
    "END:VEVENT",
    "END:VCALENDAR",
    "",
  ];
  triggerFileDownload(`SilentWill-Vault-${safeVaultId}-CheckIn.ics`, lines.join("\r\n"), "text/calendar;charset=utf-8");
  showToast(`Downloaded calendar reminder (.ics) for Vault #${safeVaultId}`);
}

function openEmergencyClaimKit({ mode = "story", vaultId = "1", contractAddr = "" } = {}) {
  const backdrop = $("claim-kit-backdrop");
  const detailsEl = $("claim-kit-details");
  if (!backdrop || !detailsEl) return;

  const safeVaultId = /^[1-9]\d*$/.test(String(vaultId || "").trim()) ? String(vaultId).trim() : "1";
  const hasLiveContract = isValidLiveAddress(contractAddr);
  const safeLink = buildSafeAppLink({ mode: hasLiveContract ? "live" : mode, vaultId: safeVaultId, contractAddr });
  const contractDisplay = hasLiveContract
    ? contractAddr
    : "Sandbox Preview (deploy on Chain 97 to attach your live 0x contract)";

  activeClaimKitPayload = {
    vaultId: safeVaultId,
    contractDisplay,
    network: "BNB Smart Chain Testnet (Chain ID 97)",
    safeLink,
  };

  detailsEl.replaceChildren();
  detailsEl.append(
    createProfileKvRow("Vault ID", `#${activeClaimKitPayload.vaultId}`),
    createProfileKvRow("Safe Contract", activeClaimKitPayload.contractDisplay),
    createProfileKvRow("Network", activeClaimKitPayload.network),
    createProfileKvRow("Privacy-Safe App Link", activeClaimKitPayload.safeLink),
    createProfileKvRow("Vault Balance", "[OMITTED FOR PRIVACY]", { locked: true }),
    createProfileKvRow("Percentage Splits", "[OMITTED FOR PRIVACY]", { locked: true })
  );

  backdrop.hidden = false;
  $("btn-print-claim-kit")?.focus();
}

function closeEmergencyClaimKit() {
  const backdrop = $("claim-kit-backdrop");
  if (backdrop) backdrop.hidden = true;
}

function downloadClaimKitText() {
  if (!activeClaimKitPayload) return;
  const p = activeClaimKitPayload;
  const lines = [
    "============================================================",
    "SILENTWILL ZERO-LEAK EMERGENCY CLAIM KIT",
    "============================================================",
    `Vault ID:              #${p.vaultId}`,
    `Safe Contract:         ${p.contractDisplay}`,
    `Network:               ${p.network}`,
    `Privacy-Safe App Link: ${p.safeLink}`,
    "Vault Balance:         [OMITTED FOR PRIVACY]",
    "Percentage Splits:     [OMITTED FOR PRIVACY]",
    "",
    "STEP-BY-STEP RECOVERY INSTRUCTIONS:",
    "1. Open the Privacy-Safe App Link above in MetaMask, Rabby, or a desktop browser wallet.",
    "2. Connect your registered Beneficiary or Guardian wallet on BNB Smart Chain Testnet (Chain ID 97).",
    "3. Open Claim Profile in the top bar (or load the Vault ID above).",
    "4. If guarded, guardians tap Approve Emergency Unlock; once unlocked, beneficiaries tap Claim My Private Share.",
    "5. Tap Reveal My Private Values (free signature) to decrypt only your own private payout.",
    "",
    "PRIVACY GUARANTEE:",
    "This card intentionally omits balances, percentages, and private keys.",
    "============================================================",
    "",
  ];
  triggerFileDownload(
    `SilentWill-Vault-${p.vaultId}-Emergency-Claim-Kit.txt`,
    lines.join("\n"),
    "text/plain;charset=utf-8"
  );
  showToast(`Downloaded zero-leak Emergency Claim Kit for Vault #${p.vaultId}`);
}

async function refreshMyVaultInbox({ silent = true } = {}) {
  if (
    !liveState.account ||
    !isValidLiveAddress(liveState.vaultAddress) ||
    liveState.chainId !== BSC_TESTNET.chainIdDec
  ) {
    liveState.inboxMatches = [];
    liveState.scanningInbox = false;
    renderLiveInbox();
    updateClaimAlertBanner();
    updateClaimProfileScanBanner();
    if ($("claim-profile-backdrop") && !$("claim-profile-backdrop").hidden) {
      renderClaimProfile();
    }
    return;
  }
  liveState.scanningInbox = true;
  updateClaimProfileScanBanner();
  if ($("claim-profile-backdrop") && !$("claim-profile-backdrop").hidden) {
    renderClaimProfile();
  }
  try {
    const res = await scanMyLiveVaults({
      vaultAddress: liveState.vaultAddress,
      viewerAddress: liveState.account,
    });
    const scannedAtSec = Math.floor(Date.now() / 1000);
    liveState.inboxMatches = (res.matches || []).map((m) => ({ ...m, scannedAtSec }));
    liveState.lastScanAt = Date.now();
    liveState.lastScanTotalVaults = Number(res.totalVaults || 0);
    liveState.lastScanContract = res.contractAddress || liveState.vaultAddress;
    if (getLiveAlertMatches().length > 0) {
      alertBannerDismissed = false;
    }
    renderLiveInbox();
    updateClaimAlertBanner();

    const actionable = liveState.inboxMatches.find(
      (m) => m.isBeneficiary && !m.claimed && (m.stateCode === 2 || m.unlockReady)
    );
    if (actionable) {
      const key = `${liveState.account.toLowerCase()}:${liveState.vaultAddress.toLowerCase()}:${actionable.vaultId}:${actionable.statusText}`;
      if (!liveState.notifiedKeys.has(key)) {
        liveState.notifiedKeys.add(key);
        showToast(
          actionable.stateCode === 2
            ? `Notification: You have a private share ready to claim on Vault #${actionable.vaultId}!`
            : `Notification: Vault #${actionable.vaultId} is ready to unlock and claim!`
        );
      }
    } else if (!silent && liveState.inboxMatches.length === 0) {
      showToast(`No live vaults found on contract ${shortHex(liveState.vaultAddress, 8, 6)}.`);
    }
  } catch (err) {
    if (!silent) {
      showToast(friendlyWalletError(err), { isError: true });
    }
  } finally {
    liveState.scanningInbox = false;
    updateClaimProfileScanBanner();
    if ($("claim-profile-backdrop") && !$("claim-profile-backdrop").hidden) {
      renderClaimProfile();
    }
  }
}

function clearWalletDisplay(toastMsg = "") {
  resetZamaSession();
  if (liveState.unlockTimer) {
    clearInterval(liveState.unlockTimer);
    liveState.unlockTimer = null;
  }
  liveState.account = "";
  liveState.chainId = 0;
  liveState.loadedVaultKey = "";
  liveState.vaultMeta = null;
  liveState.lastBalances = null;
  liveState.lastCUsdcHandle = "";
  liveState.decryptedCUsdc = null;
  liveState.decryptedCUsdcRaw = null;
  liveState.setupExpanded = false;
  liveState.inboxMatches = [];
  liveState.notifiedKeys.clear();
  liveState.scanningInbox = false;
  liveState.lastScanAt = 0;
  liveState.lastScanTotalVaults = 0;
  liveState.lastScanContract = "";
  liveState.profileDecryptedByKey.clear();
  liveState.profileClaimableByKey.clear();
  clearLiveDecryptedResults();
  if ($("btn-live-unwrap-cusdc")) $("btn-live-unwrap-cusdc").hidden = true;
  if ($("btn-live-unwrap-vault")) $("btn-live-unwrap-vault").hidden = true;
  if ($("live-claimable-banner")) $("live-claimable-banner").hidden = true;

  if (liveState.claimMode && isValidLiveAddress(liveState.vaultAddress) && liveState.vaultId) {
    liveActions?.refreshLiveVaultMeta(liveState.vaultId).catch(() => {});
  } else if ($("live-step-manage")) {
    $("live-step-manage").hidden = true;
  }
  if ($("wallet-tbnb-out")) $("wallet-tbnb-out").textContent = "-";
  if ($("wallet-usdc-out")) $("wallet-usdc-out").textContent = "-";
  if ($("wallet-cusdc-out")) $("wallet-cusdc-out").textContent = "Hidden handle";
  if ($("menu-wallet-tbnb")) $("menu-wallet-tbnb").textContent = "-";
  if ($("menu-wallet-usdc")) $("menu-wallet-usdc").textContent = "-";

  setLiveProgress("live-setup-progress", "");
  setLiveProgress("live-create-progress", "");
  setLiveProgress("live-manage-progress", "");
  setFheStepper("live-fhe-stepper", -1);
  setFheStepper("live-manage-fhe-stepper", -1);
  syncHeaderWalletUI();
  syncSetupCardUI();
  renderLiveInbox();
  updateClaimAlertBanner();
  updateClaimProfileScanBanner();
  if ($("claim-profile-backdrop") && !$("claim-profile-backdrop").hidden) {
    renderClaimProfile();
  }
  if (toastMsg) {
    showToast(toastMsg);
  }
}

// Lane switching
function switchLane(lane) {
  activeLane = lane;
  document.querySelectorAll(".lane-panel").forEach((el) => {
    const active = el.id === `lane-${lane}`;
    el.classList.toggle("is-active", active);
    el.hidden = !active;
  });
  document.querySelectorAll("[data-lane]").forEach((btn) => {
    btn.classList.toggle("is-active", btn.dataset.lane === lane);
  });
  $("mobile-action-bar").classList.toggle("is-hidden", lane !== "story");
  const navActive = document.querySelector("#desktop-nav .nav-tab.is-active");
  moveGlidePill($("desktop-nav-pill"), navActive);
  if (lane === "story") {
    requestAnimationFrame(() => syncAllGlidePills({ instant: true }));
  }
  window.scrollTo({ top: 0, behavior: "smooth" });
}

// Mobile segmented view switch inside Story Mode
function switchMobilePane(pane) {
  $("story-workbench").dataset.mobilePane = pane;
  document.querySelectorAll("[data-mobile-pane]").forEach((btn) => {
    const active = btn.dataset.mobilePane === pane;
    btn.classList.toggle("is-active", active);
    btn.setAttribute("aria-selected", String(active));
  });
  const mobActive = document.querySelector("#mobile-view-switch .seg-btn.is-active");
  moveGlidePill($("mobile-pane-pill"), mobActive);
  if (pane === "lenses") {
    requestAnimationFrame(() => {
      const roleActive = document.querySelector("#role-strip .role-pill.is-active");
      moveGlidePill($("role-strip-pill"), roleActive, { instant: true });
    });
  }
}

// Lane 2: Testnet setup
function renderZamaContracts() {
  const list = $("zama-contracts-list");
  list.replaceChildren();
  ZAMA_BSC_TESTNET.forEach((c) => {
    const row = document.createElement("div");
    row.className = "kv-row";
    const key = document.createElement("span");
    key.className = "kv-key";
    key.textContent = c.label;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "handle-copy";
    btn.dataset.copy = c.address;
    btn.textContent = shortHex(c.address, 8, 6);
    row.append(key, btn);
    list.appendChild(row);
  });
}

function setBanner(id, message, ok) {
  const el = $(id);
  el.hidden = false;
  el.textContent = message;
  el.classList.toggle("is-ok", Boolean(ok));
  el.classList.toggle("is-err", ok === false);
}

// Lane 3: Proof renderer & loader (always renders static fallback immediately; never hangs on loading)
function renderProofCard(data) {
  const info = data || PROOF_FALLBACK;
  const list = $("proof-summary-list");
  const inv = $("proof-invariants-list");
  const badge = $("proof-passing-badge");
  if (!list || !inv) return;

  const passed = info.localVerification?.passed ?? 10;
  const total = info.localVerification?.total ?? 10;
  if (badge) {
    badge.textContent = `${passed}/${total} Invariant Tests Passing`;
  }

  const explorerBase = String(info.bscTestnet?.explorerBaseUrl || BSC_TESTNET_EXPLORER).replace(/\/+$/, "");

  const makeRow = (label, valueEl) => {
    const row = document.createElement("div");
    row.className = "kv-row";
    const key = document.createElement("span");
    key.className = "kv-key";
    key.textContent = label;
    row.append(key, valueEl);
    return row;
  };

  const makeCopyAndLink = (addr, linkLabel = "View on BscScan Testnet ↗") => {
    const wrap = document.createElement("div");
    wrap.className = "proof-inline-actions";
    const copyBtn = document.createElement("button");
    copyBtn.type = "button";
    copyBtn.className = "handle-copy";
    copyBtn.dataset.copy = addr;
    copyBtn.textContent = shortHex(addr, 8, 6);
    const link = document.createElement("a");
    link.className = "ledger-link";
    link.href = `${explorerBase}/address/${addr}`;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    link.textContent = linkLabel;
    wrap.append(copyBtn, link);
    return wrap;
  };

  list.replaceChildren();

  const sha = String(info.contract?.sha256 || PROOF_FALLBACK.contract.sha256);
  const hashBtn = document.createElement("button");
  hashBtn.type = "button";
  hashBtn.className = "handle-copy";
  hashBtn.dataset.copy = sha;
  hashBtn.textContent = shortHex(sha, 10, 6);

  const activeVaultAddr = isValidLiveAddress(liveState.vaultAddress)
    ? liveState.vaultAddress
    : isValidLiveAddress(info.bscTestnet?.vaultAddress)
      ? info.bscTestnet.vaultAddress
      : "";
  const cUsdcAddr = String(
    info.bscTestnet?.zamaOfficialContracts?.cUsdcMock || "0xbD875FBC6048461f703691793049Da082CeF9e78"
  );

  const contractValueEl = activeVaultAddr
    ? makeCopyAndLink(activeVaultAddr, "View on BscScan Testnet ↗")
    : makeCopyAndLink(cUsdcAddr, "View cUSDCMock on BscScan Testnet ↗");
  const contractRowLabel = activeVaultAddr ? "SilentWillVault (Chain 97)" : "Verified ERC-7984 Token (Chain 97)";

  const hhSpan = document.createElement("span");
  hhSpan.className = "kv-val tabular";
  hhSpan.textContent = String(info.localVerification?.hardhatFhevmSuite || "3/3 passed");

  const baseSpan = document.createElement("span");
  baseSpan.className = "kv-val mono-dim";
  baseSpan.textContent = String(info.contract?.configBase || "ZamaMultiChainConfig");

  list.append(
    makeRow("Contract SHA-256", hashBtn),
    makeRow(contractRowLabel, contractValueEl),
    makeRow("Hardhat FHEVM Suite", hhSpan),
    makeRow("Config Base", baseSpan)
  );

  // Render clickable BscScan tx links for createVault, syncTrust, and claim if present in proof.json or live session
  const txMap = {
    createVault: info.bscTestnet?.txs?.createVault || "",
    syncTrust: info.bscTestnet?.txs?.syncTrust || "",
    claim: info.bscTestnet?.txs?.claim || "",
  };
  const fromList = Array.isArray(info.bscTestnet?.transactions) ? info.bscTestnet.transactions : [];
  fromList.forEach((tx) => {
    const name = String(tx?.action || tx?.name || "").toLowerCase();
    const h = String(tx?.txHash || tx?.hash || "");
    if (!/^0x[a-fA-F0-9]{64}$/.test(h)) return;
    if (!txMap.createVault && name.includes("create")) txMap.createVault = h;
    if (!txMap.syncTrust && name.includes("sync")) txMap.syncTrust = h;
    if (!txMap.claim && name.includes("claim")) txMap.claim = h;
  });
  (liveState.proofTxs || []).forEach((tx) => {
    const name = String(tx?.action || "").toLowerCase();
    const h = String(tx?.txHash || "");
    if (!/^0x[a-fA-F0-9]{64}$/.test(h)) return;
    if (!txMap.createVault && name.includes("createvault")) txMap.createVault = h;
    if (!txMap.syncTrust && name.includes("synctrust")) txMap.syncTrust = h;
    if (!txMap.claim && name.includes("claim")) txMap.claim = h;
  });

  const txEntries = [
    ["createVault Tx", txMap.createVault],
    ["syncTrust Tx", txMap.syncTrust],
    ["claim Tx", txMap.claim],
  ].filter(([, hash]) => /^0x[a-fA-F0-9]{64}$/.test(String(hash || "")));

  txEntries.forEach(([label, hash]) => {
    const link = document.createElement("a");
    link.className = "ledger-link";
    link.href = `${explorerBase}/tx/${hash}`;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    link.textContent = `${shortHex(hash, 8, 6)} · View on BscScan ↗`;
    list.appendChild(makeRow(label, link));
  });

  inv.replaceChildren();
  const items = Array.isArray(info.localVerification?.invariantsCovered)
    ? info.localVerification.invariantsCovered
    : PROOF_FALLBACK.localVerification.invariantsCovered;
  items.forEach((entry) => {
    const li = document.createElement("li");
    li.textContent = String(entry);
    inv.appendChild(li);
  });
}

async function loadProofJson() {
  // Render bundled fallback immediately so this card never hangs on a loading state
  proofData = PROOF_FALLBACK;
  renderProofCard(PROOF_FALLBACK);

  const urls = ["/proof.json", "./proof.json"];
  for (const url of urls) {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 8000);
    try {
      const res = await fetch(url, { signal: controller.signal, cache: "no-cache" });
      if (!res.ok) continue;
      const fresh = await res.json();
      if (fresh && fresh.contract) {
        proofData = fresh;
        const canonical = String(fresh.bscTestnet?.vaultAddress || "").trim();
        if (isValidLiveAddress(canonical) && !pendingSharedContract && !isValidLiveAddress(liveState.vaultAddress)) {
          liveState.vaultAddress = canonical;
          if ($("custom-vault-address")) $("custom-vault-address").value = canonical;
          syncSetupCardUI();
          updateClaimProfileScanBanner();
          if (liveState.account && liveState.chainId === BSC_TESTNET.chainIdDec) {
            refreshMyVaultInbox({ silent: true }).catch(() => {});
          }
        }
        renderProofCard(fresh);
        return;
      }
    } catch {
      // Keep bundled fallback rendered cleanly on transient or offline fetch failures
    } finally {
      clearTimeout(timeoutId);
    }
  }
}

// Event wiring
function bindEvents() {
  document.querySelectorAll("[data-lane]").forEach((btn) => {
    btn.addEventListener("click", () => switchLane(btn.dataset.lane));
  });

  document.querySelectorAll("[data-mobile-pane]").forEach((btn) => {
    btn.addEventListener("click", () => switchMobilePane(btn.dataset.mobilePane));
  });

  $("toggle-autobalance")?.addEventListener("click", () => {
    setAutoBalance(!autoBalance);
    showToast(
      autoBalance
        ? "Auto-keep at 100% ON: sliders balance automatically"
        : "Auto-keep at 100% OFF: drag freely to test invalid 105% no-op"
    );
  });

  $("btn-primary-action")?.addEventListener("click", handlePrimaryButton);
  $("btn-mobile-primary")?.addEventListener("click", handlePrimaryButton);
  $("btn-veto-trigger")?.addEventListener("click", handleVeto);
  $("btn-fast-forward")?.addEventListener("click", handleActivate);

  // Story Mode: Recipient count picker ([1][2][3][4])
  const DEFAULT_STORY_SPLITS = {
    1: [10000, 0, 0, 0],
    2: [7000, 3000, 0, 0],
    3: [5000, 3000, 2000, 0],
    4: [4000, 3000, 2000, 1000],
  };
  document.querySelectorAll("[data-story-recipients]").forEach((btn) => {
    btn.addEventListener("click", () => {
      if (state.vaultState === "Activated" || state.vaultState === "Cancelled") return;
      const count = Math.max(1, Math.min(4, Number(btn.dataset.storyRecipients) || 2));
      storyRecipientCount = count;
      const next = [...state.draftWeightsBps];
      for (let i = count; i < 4; i++) next[i] = 0;
      const activeSum = next.slice(0, count).reduce((a, b) => a + b, 0);
      if (activeSum !== TOTAL_BPS) {
        state.draftWeightsBps = [...DEFAULT_STORY_SPLITS[count]];
      } else {
        state.draftWeightsBps = next;
      }
      if (count === 4) storyShowZeroSlots = false;
      renderAllocationUI();
      renderDial();
    });
  });

  $("btn-story-toggle-zero")?.addEventListener("click", () => {
    storyShowZeroSlots = !storyShowZeroSlots;
    renderAllocationUI();
  });

  // Story Mode: Guardian count picker ([0][1][2][3])
  document.querySelectorAll("[data-story-guardians]").forEach((btn) => {
    btn.addEventListener("click", () => {
      if (state.vaultState !== "Active") return;
      const count = Math.max(0, Math.min(3, Number(btn.dataset.storyGuardians)));
      storyGuardianCount = count;
      state.approvals = state.approvals.filter((idx) => idx < count);
      renderGuardians();
      renderPrimaryAction();
    });
  });

  $("btn-story-timer-unlock")?.addEventListener("click", () => {
    if (state.vaultState === "Active") handleActivate();
  });

  $("vault-amount-input")?.addEventListener("input", (e) => {
    const micro = parseDollarInputToMicro(e.target.value);
    if (micro > 0n) {
      state.amountMicro = micro;
      renderAllocationUI();
      renderDial();
      if ($("mob-action-total")) $("mob-action-total").textContent = formatMicroUSDC(state.amountMicro);
    }
  });

  document.querySelectorAll("[data-amount]").forEach((btn) => {
    btn.addEventListener("click", () => {
      if ($("vault-amount-input")) $("vault-amount-input").value = btn.dataset.amount;
      state.amountMicro = parseDollarInputToMicro(btn.dataset.amount);
      renderAllocationUI();
      renderDial();
      if ($("mob-action-total")) $("mob-action-total").textContent = formatMicroUSDC(state.amountMicro);
    });
  });

  $("btn-share-auditor")?.addEventListener("click", () => {
    if (state.activeRole.startsWith("slot")) {
      const slotIdx = Number(state.activeRole.slice(4));
      state.auditorSharedSlot = slotIdx;
      pushLog("ReceiptSharedWithAuditor", `id=1 · slot=${slotIdx + 1} only · siblings stay blocked`);
      renderAll();
      openAuditorModal(slotIdx);
      showToast(`Shared ONLY Slot ${slotIdx + 1}'s receipt with auditor`);
    }
  });

  // Story Mode 1-Click Check-In, Calendar Reminder (.ics) & Zero-Leak Emergency Claim Kit
  $("btn-story-checkin")?.addEventListener("click", handleStoryCheckIn);
  $("btn-story-ics")?.addEventListener("click", () => {
    downloadCheckInIcs({
      mode: "story",
      vaultId: "1",
      contractAddr: liveState.vaultAddress,
    });
  });
  $("btn-story-claim-kit")?.addEventListener("click", () => {
    openEmergencyClaimKit({
      mode: "story",
      vaultId: "1",
      contractAddr: liveState.vaultAddress,
    });
  });

  // Judge Preview Beneficiary Alert toggle in Story Mode Private Lens (only active when no live wallet connected)
  $("btn-preview-beneficiary-alert")?.addEventListener("click", () => {
    if (liveState.account) {
      showToast("Disconnect your live wallet first to preview Story Mode alerts.");
      return;
    }
    storyPreviewAlert = !storyPreviewAlert;
    if (storyPreviewAlert) alertBannerDismissed = false;
    updateClaimAlertBanner();
    if ($("claim-profile-backdrop") && !$("claim-profile-backdrop").hidden) {
      renderClaimProfile();
    }
    showToast(
      storyPreviewAlert
        ? "Previewing Beneficiary Alert banner & Claim Profile flow"
        : "Hid Beneficiary Alert preview"
    );
  });

  // Claim Profile Drawer, Top Notification Banner, Auditor Modal & Claim Kit Modal controls
  $("btn-claim-profile")?.addEventListener("click", openClaimProfile);
  $("btn-alert-open-profile")?.addEventListener("click", openClaimProfile);
  $("btn-alert-dismiss")?.addEventListener("click", () => {
    alertBannerDismissed = true;
    updateClaimAlertBanner();
  });
  $("btn-close-claim-profile")?.addEventListener("click", closeClaimProfile);
  $("claim-profile-backdrop")?.addEventListener("click", (e) => {
    if (e.target === $("claim-profile-backdrop")) closeClaimProfile();
  });
  $("tab-profile-open")?.addEventListener("click", () => {
    liveState.profileTab = "open";
    renderClaimProfile();
  });
  $("tab-profile-claimed")?.addEventListener("click", () => {
    liveState.profileTab = "claimed";
    renderClaimProfile();
  });
  $("btn-profile-rescan")?.addEventListener("click", async () => {
    setBtnBusy("btn-profile-rescan", true, "Scanning...");
    try {
      await refreshMyVaultInbox({ silent: false });
      renderClaimProfile();
    } finally {
      setBtnBusy("btn-profile-rescan", false);
    }
  });
  $("btn-profile-attach-contract")?.addEventListener("click", async () => {
    const inputEl = $("profile-alt-contract-input");
    const addr = inputEl?.value.trim() || "";
    if (!isValidAddress(addr)) {
      showToast("Enter a valid 42-character 0x SilentWillVault address.", { isError: true });
      return;
    }
    setBtnBusy("btn-profile-attach-contract", true, "Checking...");
    try {
      const code = await rpcGetCode(addr);
      if (!code || code.length <= 2) {
        showToast(`No deployed contract found at ${shortHex(addr, 8, 6)}.`, { isError: true });
        return;
      }
      liveState.vaultAddress = addr;
      liveState.profileDecryptedByKey.clear();
      liveState.profileClaimableByKey.clear();
      saveContractAddress(addr);
      if ($("custom-vault-address")) $("custom-vault-address").value = addr;
      if (inputEl) inputEl.value = "";
      syncSetupCardUI();
      renderProofCard(proofData || PROOF_FALLBACK);
      updateClaimProfileScanBanner();
      showToast(`Switched scanner to contract ${shortHex(addr, 8, 6)}`);
      if (liveState.account && liveState.chainId === BSC_TESTNET.chainIdDec) {
        await refreshMyVaultInbox({ silent: false });
      } else {
        renderClaimProfile();
      }
    } catch (err) {
      showToast(friendlyWalletError(err), { isError: true });
    } finally {
      setBtnBusy("btn-profile-attach-contract", false);
    }
  });

  $("btn-close-auditor-modal")?.addEventListener("click", closeAuditorModal);
  $("auditor-modal-backdrop")?.addEventListener("click", (e) => {
    if (e.target === $("auditor-modal-backdrop")) closeAuditorModal();
  });

  $("btn-close-claim-kit")?.addEventListener("click", closeEmergencyClaimKit);
  $("claim-kit-backdrop")?.addEventListener("click", (e) => {
    if (e.target === $("claim-kit-backdrop")) closeEmergencyClaimKit();
  });
  $("btn-print-claim-kit")?.addEventListener("click", () => window.print());
  $("btn-download-claim-kit")?.addEventListener("click", downloadClaimKitText);

  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    if ($("claim-kit-backdrop") && !$("claim-kit-backdrop").hidden) {
      closeEmergencyClaimKit();
    } else if ($("auditor-modal-backdrop") && !$("auditor-modal-backdrop").hidden) {
      closeAuditorModal();
    } else if ($("claim-profile-backdrop") && !$("claim-profile-backdrop").hidden) {
      closeClaimProfile();
    }
  });

  // Tap-to-copy delegation
  document.body.addEventListener("click", async (e) => {
    const target = e.target.closest("[data-copy]");
    if (!target || !target.dataset.copy) return;
    try {
      await navigator.clipboard.writeText(target.dataset.copy);
      showToast(`Copied ${shortHex(target.dataset.copy, 8, 6)}`);
    } catch {
      showToast("Copy unavailable in this browser", { isError: true });
    }
  });

  // -------------------------------------------------------------------------
  // Live BSC Testnet (Chain 97) Simplified 3-Step Zama FHE Studio
  // -------------------------------------------------------------------------
  const ZERO_PLACEHOLDERS = [
    "0x000000000000000000000000000000000000deA1",
    "0x000000000000000000000000000000000000dEa2",
    "0x000000000000000000000000000000000000DEA3",
    "0x000000000000000000000000000000000000DeA4",
    "0x000000000000000000000000000000000000Dea5",
    "0x000000000000000000000000000000000000dEA6",
  ];

  const isBurnPlaceholder = (addr) =>
    ZERO_PLACEHOLDERS.some((p) => p.toLowerCase() === String(addr || "").trim().toLowerCase());

  const DEFAULT_LIVE_PCTS = {
    1: [100, 0, 0, 0],
    2: [70, 30, 0, 0],
    3: [50, 30, 20, 0],
    4: [40, 30, 20, 10],
  };

  const pushLiveProof = (action, txHash, detail = "") => {
    liveState.proofTxs.unshift({
      action,
      txHash: txHash || "",
      detail,
      time: nowClock(),
      explorerUrl: txHash ? `${BSC_TESTNET_EXPLORER}/tx/${txHash}` : "",
    });
    const summary = $("live-proof-summary");
    if (summary) summary.textContent = `Transaction Proof Log (${liveState.proofTxs.length})`;
    const list = $("live-proof-log");
    if (!list) return;
    list.textContent = "";
    liveState.proofTxs.forEach((entry) => {
      const li = document.createElement("li");
      li.className = "ledger-item";

      const top = document.createElement("div");
      top.className = "ledger-top";
      const ev = document.createElement("span");
      ev.className = "ledger-event";
      ev.textContent = entry.action;
      const tm = document.createElement("span");
      tm.className = "ledger-time tabular";
      tm.textContent = entry.time;
      top.append(ev, tm);

      const det = document.createElement("div");
      det.className = "ledger-detail";
      if (entry.detail) {
        const span = document.createElement("span");
        span.textContent = `${entry.detail} `;
        det.appendChild(span);
      }
      if (entry.explorerUrl) {
        const link = document.createElement("a");
        link.className = "ledger-link";
        link.href = entry.explorerUrl;
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        link.textContent = `BscScan ${shortHex(entry.txHash, 8, 6)} ↗`;
        det.appendChild(link);
      }
      li.append(top, det);
      list.appendChild(li);
    });
  };

  const setBtnBusy = (id, busy, label) => {
    const btn = $(id);
    if (!btn) return;
    if (busy) {
      if (!btn.dataset.origLabel) btn.dataset.origLabel = btn.textContent;
      btn.disabled = true;
      if (label) btn.textContent = label;
    } else {
      btn.disabled = false;
      if (btn.dataset.origLabel) {
        btn.textContent = btn.dataset.origLabel;
        delete btn.dataset.origLabel;
      }
    }
  };

  const formatPrepDollarLabel = (val) => {
    const n = Number(val || 500);
    return Number.isFinite(n) ? `$${n.toLocaleString("en-US")}` : "$500";
  };

  const buildLiveBeneficiaries = () => {
    const active = [];
    const used = new Set();
    for (let i = 0; i < liveState.recipientCount; i++) {
      let addr = $(`live-ben-${i}`)?.value.trim() || "";
      if (i === 0 && !addr && liveState.account) addr = liveState.account;
      if (!isValidLiveAddress(addr)) {
        throw new Error(`Enter a valid 0x wallet address for Person ${i + 1}.`);
      }
      const lower = addr.toLowerCase();
      if (used.has(lower)) {
        throw new Error(`Each person needs a unique wallet address (duplicate at Person ${i + 1}).`);
      }
      used.add(lower);
      active.push(addr);
    }
    const padded = [...active];
    while (padded.length < 4) {
      const candidate = ZERO_PLACEHOLDERS.find((p) => !used.has(p.toLowerCase()));
      if (!candidate) throw new Error("Could not generate a unique privacy slot address.");
      used.add(candidate.toLowerCase());
      padded.push(candidate);
    }
    return padded;
  };

  const getDraftLiveWeightsBps = () => {
    return [0, 1, 2, 3].map((i) => {
      if (i >= liveState.recipientCount) return 0;
      const num = Number($(`live-pct-${i}`)?.value ?? 0);
      return Number.isFinite(num) ? Math.min(10000, Math.max(0, Math.round(num * 100))) : 0;
    });
  };

  const getEditLiveWeightsBps = () => {
    const bens = liveState.vaultMeta?.beneficiaries || [];
    return [0, 1, 2, 3].map((i) => {
      const inp = $(`live-edit-pct-${i}`);
      if (inp?.disabled) return 0;
      if (bens[i] && isBurnPlaceholder(bens[i])) return 0;
      const num = Number(inp?.value ?? 0);
      return Number.isFinite(num) ? Math.min(10000, Math.max(0, Math.round(num * 100))) : 0;
    });
  };

  const updateLiveSplitSum = () => {
    const bps = getDraftLiveWeightsBps();
    const sum = bps.reduce((a, b) => a + b, 0);
    const pill = $("live-split-sum-pill");
    if (!pill) return;
    pill.textContent = `Total: ${(sum / 100).toFixed(2).replace(/\.00$/, "")}%`;
    pill.classList.toggle("is-ok", sum === 10000);
    pill.classList.toggle("is-warn", sum !== 10000);
  };

  const updateLiveEditSplitSum = () => {
    const bps = getEditLiveWeightsBps();
    const sum = bps.reduce((a, b) => a + b, 0);
    const pill = $("live-edit-sum-pill");
    if (!pill) return;
    pill.textContent = `Total: ${(sum / 100).toFixed(2).replace(/\.00$/, "")}%`;
    pill.classList.toggle("is-ok", sum === 10000);
    pill.classList.toggle("is-warn", sum !== 10000);
  };

  const renderZeroSlotsDrawer = () => {
    const demoNote = $("live-demo-addr-note");
    if (demoNote) {
      const demoSlots = [];
      for (let i = 0; i < liveState.recipientCount; i++) {
        const val = $(`live-ben-${i}`)?.value.trim() || "";
        if (val && isBurnPlaceholder(val)) {
          demoSlots.push(`Person ${i + 1}`);
        }
      }
      if (demoSlots.length > 0) {
        demoNote.hidden = false;
        demoNote.textContent = `Tip: ${demoSlots.join(", ")} currently uses a demo test address for quick solo testing. Replace it with a real second wallet if testing 2-wallet claims.`;
      } else {
        demoNote.hidden = true;
        demoNote.textContent = "";
      }
    }

    const drawer = $("live-zero-slots-drawer");
    const summary = $("live-zero-slots-summary");
    const list = $("live-zero-slots-list");
    if (!drawer || !summary || !list) return;
    const unusedCount = Math.max(0, 4 - liveState.recipientCount);
    if (unusedCount === 0) {
      drawer.hidden = true;
      return;
    }
    drawer.hidden = false;
    summary.textContent = `Why 4 slots? ${unusedCount} unused ${unusedCount === 1 ? "slot stays" : "slots stay"} at 0% ($0 payout)`;
    list.textContent = "";

    const used = new Set();
    for (let i = 0; i < liveState.recipientCount; i++) {
      const val = ($(`live-ben-${i}`)?.value.trim() || "").toLowerCase();
      if (val) used.add(val);
    }
    for (let slot = liveState.recipientCount; slot < 4; slot++) {
      const placeholder = ZERO_PLACEHOLDERS.find((p) => !used.has(p.toLowerCase())) || ZERO_PLACEHOLDERS[slot];
      used.add(placeholder.toLowerCase());
      const row = document.createElement("div");
      row.className = "kv-row";
      const k = document.createElement("span");
      k.className = "kv-key";
      k.textContent = `Unused Privacy Slot ${slot + 1}`;
      const v = document.createElement("span");
      v.className = "kv-val mono-dim";
      v.textContent = "0% ($0.00) · privacy pad";
      row.append(k, v);
      list.appendChild(row);
    }
  };

  const syncLiveRecipientUI = ({ rebalance = false } = {}) => {
    const n = liveState.recipientCount;
    document.querySelectorAll("[data-live-recipients]").forEach((btn) => {
      btn.classList.toggle("is-active", Number(btn.dataset.liveRecipients) === n);
    });
    for (let i = 0; i < 4; i++) {
      const card = $(`live-slot-card-${i}`);
      if (card) card.hidden = i >= n;
      if (i >= n && $(`live-pct-${i}`)) $(`live-pct-${i}`).value = "0";
    }
    if (rebalance) {
      const presetPcts = DEFAULT_LIVE_PCTS[n];
      for (let i = 0; i < n; i++) {
        const inp = $(`live-pct-${i}`);
        if (inp) inp.value = String(presetPcts[i]);
      }
    }
    renderZeroSlotsDrawer();
    updateLiveSplitSum();
  };

  const syncStep2NicknameInputs = () => {
    for (let i = 0; i < 4; i++) {
      const addr = $(`live-ben-${i}`)?.value.trim() || "";
      const nameEl = $(`live-ben-name-${i}`);
      if (nameEl && document.activeElement !== nameEl) {
        nameEl.value = isValidLiveAddress(addr) ? getWalletNickname(addr) : "";
      }
    }
    for (let i = 0; i < 3; i++) {
      const addr = $(`live-g${i}`)?.value.trim() || "";
      const nameEl = $(`live-g-name-${i}`);
      if (nameEl && document.activeElement !== nameEl) {
        nameEl.value = isValidLiveAddress(addr) ? getWalletNickname(addr) : "";
      }
    }
  };

  const syncLiveGuardianUI = () => {
    const n = liveState.guardianCount;
    document.querySelectorAll("[data-live-guardians]").forEach((btn) => {
      btn.classList.toggle("is-active", Number(btn.dataset.liveGuardians) === n);
    });
    const timerWrap = $("live-timer-wrap");
    const guardiansGroup = $("live-guardians-group");
    if (timerWrap) timerWrap.hidden = n > 0;
    if (guardiansGroup) guardiansGroup.hidden = n === 0;

    if (n > 0) {
      if (liveState.guardianThreshold < 1 || liveState.guardianThreshold > n) {
        liveState.guardianThreshold = n === 3 ? 2 : 1;
      }
      for (let i = 0; i < 3; i++) {
        const card = $(`live-g-card-${i}`);
        if (card) card.hidden = i >= n;
      }
      if (liveState.account && $("live-g0") && !$("live-g0").value.trim()) {
        $("live-g0").value = liveState.account;
      }
      syncStep2NicknameInputs();
      const picker = $("live-threshold-picker");
      if (picker) {
        picker.textContent = "";
        for (let t = 1; t <= n; t++) {
          const pill = document.createElement("button");
          pill.type = "button";
          pill.className = `count-pill${liveState.guardianThreshold === t ? " is-active" : ""}`;
          pill.textContent = `${t} of ${n}`;
          pill.addEventListener("click", () => {
            liveState.guardianThreshold = t;
            syncLiveGuardianUI();
          });
          picker.appendChild(pill);
        }
      }
    }

    document.querySelectorAll("[data-unlock-sec]").forEach((btn) => {
      btn.classList.toggle("is-active", Number(btn.dataset.unlockSec) === liveState.unlockSeconds);
    });
    document.querySelectorAll("[data-veto-sec]").forEach((btn) => {
      btn.classList.toggle("is-active", Number(btn.dataset.vetoSec) === liveState.vetoSeconds);
    });
  };

  const openInlineNickEditor = (hostEl, addr, fallbackLabel, onSaved) => {
    if (!hostEl || !isValidLiveAddress(addr)) return;
    hostEl.replaceChildren();
    const wrap = document.createElement("div");
    wrap.className = "inline-nick-editor";
    const inp = document.createElement("input");
    inp.type = "text";
    inp.className = "text-input inline-nick-input";
    inp.value = getWalletNickname(addr);
    inp.placeholder = `Name (e.g. ${fallbackLabel})`;
    inp.maxLength = 32;
    inp.setAttribute("aria-label", `Edit local nickname for ${fallbackLabel}`);

    const saveBtn = document.createElement("button");
    saveBtn.type = "button";
    saveBtn.className = "secondary-btn inline-nick-save";
    saveBtn.textContent = "Save";

    const commit = () => {
      setWalletNickname(addr, inp.value);
      syncStep2NicknameInputs();
      if (typeof onSaved === "function") onSaved();
      if ($("claim-profile-backdrop") && !$("claim-profile-backdrop").hidden) {
        renderClaimProfile();
      }
      showToast(
        sanitizeNickname(inp.value)
          ? `Saved local name "${sanitizeNickname(inp.value)}" in this browser only`
          : `Cleared local name for ${shortHex(addr, 6, 4)}`
      );
    };

    saveBtn.addEventListener("click", commit);
    inp.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        commit();
      } else if (e.key === "Escape") {
        e.preventDefault();
        if (typeof onSaved === "function") onSaved();
      }
    });

    wrap.append(inp, saveBtn);
    hostEl.appendChild(wrap);
    inp.focus();
    inp.select();
  };

  const renderLiveVaultPeople = (meta) => {
    const section = $("live-vault-people-section");
    const list = $("live-vault-people-list");
    if (!section || !list) return;
    list.replaceChildren();

    const entries = [];
    if (meta.viewerIsGrantor) {
      for (let i = 0; i < 4; i++) {
        const ben = meta.beneficiaries?.[i] || "";
        if (isValidLiveAddress(ben) && !isBurnPlaceholder(ben)) {
          entries.push({
            role: i === 0 ? "Slot 1 · Primary" : `Slot ${i + 1}`,
            fallback: `Person ${i + 1}`,
            addr: ben,
          });
        }
      }
      const gCount = Number(meta.guardianCount || 0);
      for (let i = 0; i < gCount; i++) {
        const g = meta.guardians?.[i] || "";
        if (isValidLiveAddress(g)) {
          entries.push({
            role: `Guardian ${i + 1}`,
            fallback: `Guardian ${i + 1}`,
            addr: g,
          });
        }
      }
    } else if (meta.viewerIsBeneficiary && Number.isInteger(meta.viewerSlot) && meta.viewerSlot >= 0) {
      const ownAddr = meta.beneficiaries?.[meta.viewerSlot] || liveState.account;
      if (isValidLiveAddress(ownAddr)) {
        entries.push({
          role: `Your Slot (Slot ${meta.viewerSlot + 1})`,
          fallback: `Person ${meta.viewerSlot + 1}`,
          addr: ownAddr,
        });
      }
    }

    if (entries.length === 0) {
      section.hidden = true;
      return;
    }
    section.hidden = false;

    entries.forEach((entry) => {
      const row = document.createElement("div");
      row.className = "live-person-row";

      const left = document.createElement("div");
      left.className = "nick-label-wrap";
      const labelSpan = document.createElement("span");
      labelSpan.className = "field-label";
      labelSpan.textContent = formatWalletLabel(entry.addr, entry.fallback);

      const editBtn = document.createElement("button");
      editBtn.type = "button";
      editBtn.className = "nick-edit-btn";
      editBtn.title = "Rename locally (saved in this browser only)";
      editBtn.setAttribute("aria-label", `Rename ${entry.fallback} locally`);
      editBtn.textContent = "✎";
      editBtn.addEventListener("click", () => {
        openInlineNickEditor(left, entry.addr, entry.fallback, () => {
          if (liveState.vaultMeta) renderLiveVaultMeta(liveState.vaultMeta);
        });
      });

      left.append(labelSpan, editBtn);

      const roleTag = document.createElement("span");
      roleTag.className = "live-person-role";
      roleTag.textContent = entry.role;

      row.append(left, roleTag);
      list.appendChild(row);
    });
  };

  const syncLiveDepositLabel = () => {
    const val = $("live-deposit-amount")?.value || "100";
    const btn = $("btn-live-create-and-lock");
    if (btn && !btn.dataset.origLabel) {
      btn.textContent = `Create & Lock Safe (${formatPrepDollarLabel(val)})`;
    }
    document.querySelectorAll("[data-live-deposit]").forEach((chip) => {
      chip.classList.toggle("is-active", String(chip.dataset.liveDeposit) === String(val));
    });
  };

  const syncUnwrapButtons = () => {
    const hasPositiveDecrypted =
      liveState.decryptedCUsdcRaw !== null && liveState.decryptedCUsdcRaw > 0n;
    const step1Btn = $("btn-live-unwrap-cusdc");
    if (step1Btn) {
      step1Btn.hidden = !hasPositiveDecrypted;
      if (hasPositiveDecrypted && !step1Btn.dataset.origLabel) {
        step1Btn.textContent = `Unwrap $${liveState.decryptedCUsdc} to USDCMock`;
      }
    }
    const meta = liveState.vaultMeta;
    const step3Btn = $("btn-live-unwrap-vault");
    if (step3Btn) {
      const canUnwrapFromVault = Boolean(
        meta &&
          meta.viewerIsBeneficiary &&
          meta.claimed?.[meta.viewerSlot] &&
          (hasPositiveDecrypted ||
            (liveState.lastBalances && !/^0x0+$/.test(String(liveState.lastBalances.cUsdcHandle || ""))))
      );
      step3Btn.hidden = !canUnwrapFromVault;
    }
  };

  const refreshLiveBalances = async () => {
    if (!liveState.account) return;
    try {
      const bal = await readLiveBalances(liveState.account, liveState.vaultAddress);
      const nextHandle = String(bal.cUsdcHandle || "").toLowerCase();
      if (liveState.lastCUsdcHandle && nextHandle !== liveState.lastCUsdcHandle) {
        liveState.decryptedCUsdc = null;
        liveState.decryptedCUsdcRaw = null;
      }
      liveState.lastCUsdcHandle = nextHandle;
      liveState.lastBalances = bal;
      const tbnbText = formatTbnb(bal.tbnbWei);
      if ($("wallet-tbnb-out")) $("wallet-tbnb-out").textContent = tbnbText;
      if ($("menu-wallet-tbnb")) $("menu-wallet-tbnb").textContent = tbnbText;
      if ($("wallet-usdc-out")) $("wallet-usdc-out").textContent = `${bal.usdcFormatted} USDCMock`;
      if ($("menu-wallet-usdc")) $("menu-wallet-usdc").textContent = `${bal.usdcFormatted}`;
      if ($("wallet-cusdc-out")) {
        const isZero = /^0x0+$/.test(bal.cUsdcHandle);
        if (isZero) {
          liveState.decryptedCUsdc = "0.00";
          liveState.decryptedCUsdcRaw = 0n;
          $("wallet-cusdc-out").textContent = "0.00 (empty)";
        } else if (liveState.decryptedCUsdc !== null) {
          $("wallet-cusdc-out").textContent = `${liveState.decryptedCUsdc} cUSDCMock`;
        } else {
          $("wallet-cusdc-out").textContent = `Encrypted (${shortHex(bal.cUsdcHandle, 6, 4)})`;
        }
      }
      syncUnwrapButtons();
      syncSetupCardUI();
    } catch (err) {
      showToast(friendlyWalletError(err), { isError: true });
    }
  };

  const requireConnectedAccount = () => {
    if (!liveState.account) {
      throw new Error("Connect your wallet first using the top-right Connect Wallet button.");
    }
    if (liveState.chainId !== BSC_TESTNET.chainIdDec) {
      throw new Error("Switch your wallet to BNB Testnet first.");
    }
    return liveState.account;
  };

  const requireVaultAddress = () => {
    const inputAddr = $("custom-vault-address")?.value.trim() || "";
    const addr = isValidLiveAddress(inputAddr) ? inputAddr : liveState.vaultAddress;
    if (!isValidLiveAddress(addr)) {
      throw new Error("Open Advanced Contract Options to deploy or attach a SilentWillVault contract first.");
    }
    liveState.vaultAddress = addr;
    return addr;
  };

  const renderLiveVaultMeta = (meta) => {
    const nextKey = `${String(meta.vaultAddress || "").toLowerCase()}:${meta.vaultId}`;
    const vaultChanged = liveState.loadedVaultKey !== nextKey;
    liveState.loadedVaultKey = nextKey;
    if (vaultChanged) clearLiveDecryptedResults();

    liveState.vaultMeta = meta;
    liveState.vaultId = meta.vaultId;
    if ($("live-step-manage")) $("live-step-manage").hidden = false;
    if ($("live-manage-title")) $("live-manage-title").textContent = `3. Vault #${meta.vaultId}`;
    if ($("live-meta-state")) {
      $("live-meta-state").textContent = meta.stateLabel;
      $("live-meta-state").classList.toggle("is-ok", meta.stateCode === 2);
      $("live-meta-state").classList.toggle("is-warn", meta.stateCode === 1);
    }
    if ($("live-meta-counters")) {
      $("live-meta-counters").textContent = `Updates: ${meta.syncCount} · Round #${meta.triggerEpoch}`;
    }

    const viewerIsGuardian =
      Boolean(liveState.account) &&
      meta.guardians
        .slice(0, meta.guardianCount)
        .some((g) => g.toLowerCase() === liveState.account.toLowerCase());

    const roles = [];
    if (meta.viewerIsGrantor) roles.push("Owner");
    if (meta.viewerIsBeneficiary) {
      const slotAddr = meta.beneficiaries?.[meta.viewerSlot] || liveState.account;
      const nick = getWalletNickname(slotAddr);
      const slotName = nick || `Person ${meta.viewerSlot + 1}`;
      roles.push(`${slotName}${meta.claimed[meta.viewerSlot] ? " (Claimed)" : ""}`);
    }
    if (viewerIsGuardian) roles.push("Guardian");
    if ($("live-meta-role")) {
      $("live-meta-role").textContent = roles.length ? roles.join(" · ") : "Public Observer";
    }
    if ($("live-meta-handle")) {
      $("live-meta-handle").textContent = shortHex(meta.principalHandle, 10, 8);
    }

    renderLiveVaultPeople(meta);

    const principalEmpty = /^0x0+$/.test(String(meta.principalHandle || ""));
    if ($("live-finish-deposit-bar")) {
      $("live-finish-deposit-bar").hidden = !(principalEmpty && meta.stateCode === 0 && meta.viewerIsGrantor);
    }

    const editDrawer = $("live-edit-split-drawer");
    if (editDrawer) {
      editDrawer.hidden = !(meta.viewerIsGrantor && (meta.stateCode === 0 || meta.stateCode === 1));
    }
    const realIndices = [];
    for (let i = 0; i < 4; i++) {
      const ben = meta.beneficiaries?.[i] || "";
      const padded = isBurnPlaceholder(ben);
      const row = $(`live-edit-row-${i}`);
      const label = $(`live-edit-label-${i}`);
      const inp = $(`live-edit-pct-${i}`);
      const editNickBtn = $(`btn-live-edit-nick-${i}`);
      if (row) row.hidden = padded;
      if (inp) {
        inp.disabled = padded;
        if (padded) inp.value = "0";
      }
      if (!padded) {
        realIndices.push(i);
        if (label) label.textContent = formatWalletLabel(ben, `Person ${i + 1}`);
        if (editNickBtn) editNickBtn.hidden = false;
      } else if (editNickBtn) {
        editNickBtn.hidden = true;
      }
    }
    if (vaultChanged && realIndices.length > 0) {
      const currentSum = getEditLiveWeightsBps().reduce((a, b) => a + b, 0);
      if (currentSum !== 10000) {
        const defaults = DEFAULT_LIVE_PCTS[realIndices.length] || [100, 0, 0, 0];
        realIndices.forEach((slotIdx, pos) => {
          const inp = $(`live-edit-pct-${slotIdx}`);
          if (inp) inp.value = String(defaults[pos] ?? 0);
        });
      }
    }
    updateLiveEditSplitSum();

    const roleTip = $("live-role-tip");
    if (roleTip) {
      if (meta.viewerIsBeneficiary && !meta.viewerIsGrantor) {
        roleTip.hidden = false;
        roleTip.textContent =
          "Claiming needs only a tiny bit of tBNB gas (no USDCMock setup needed). Revealing your private amount is a free signature.";
      } else if (meta.viewerIsGrantor) {
        roleTip.hidden = false;
        roleTip.textContent =
          "Share this safe with recipients or guardians using Copy Safe Link above. The link carries only the contract and Vault ID, never any wallet addresses or amounts.";
      } else {
        roleTip.hidden = true;
        roleTip.textContent = "";
      }
    }

    const ownerSafetyBar = $("live-owner-safety-bar");
    if (ownerSafetyBar) {
      ownerSafetyBar.hidden = !(meta.viewerIsGrantor && (meta.stateCode === 0 || meta.stateCode === 1));
    }

    syncClaimModeLayout();

    const clockOffset = Number.isFinite(meta.chainNow)
      ? meta.chainNow - Math.floor(Date.now() / 1000)
      : 0;
    const updateCountdown = () => {
      const nowSec = Math.floor(Date.now() / 1000) + clockOffset;
      const vetoElapsed = meta.stateCode === 1 && nowSec >= meta.triggerInitiatedAt + meta.vetoWindow;
      const unlockReached = meta.stateCode === 0 && meta.unlockTime > 0 && nowSec >= meta.unlockTime;

      if ($("live-meta-unlock")) {
        if (meta.stateCode === 3) {
          $("live-meta-unlock").textContent = "Cancelled (principal refunded to owner)";
        } else if (meta.stateCode === 2) {
          $("live-meta-unlock").textContent = "Unlocked and ready for private claims";
        } else if (meta.stateCode === 1) {
          const left = Math.max(0, meta.triggerInitiatedAt + meta.vetoWindow - nowSec);
          $("live-meta-unlock").textContent =
            left > 0 ? `Safety veto window: ${left}s left` : "Veto window finished: ready to unlock";
        } else if (meta.unlockTime > 0) {
          const left = Math.max(0, meta.unlockTime - nowSec);
          $("live-meta-unlock").textContent =
            left > 0 ? `Scheduled unlock in ${left}s` : "Unlock time reached: ready to unlock";
        } else {
          $("live-meta-unlock").textContent = `Guardians: ${meta.triggerApprovals}/${meta.guardianThreshold} approvals`;
        }
      }

      if ($("live-checkin-due")) {
        if (meta.stateCode === 1) {
          const left = Math.max(0, meta.triggerInitiatedAt + meta.vetoWindow - nowSec);
          $("live-checkin-due").textContent =
            left > 0 ? `Check in within ${formatDurationShort(left)} to veto` : "Veto window elapsed";
        } else if (meta.unlockTime > 0) {
          const left = Math.max(0, meta.unlockTime - nowSec);
          $("live-checkin-due").textContent =
            left > 0 ? `Next check-in due in ${formatDurationShort(left)}` : "Unlock timer reached";
        } else {
          $("live-checkin-due").textContent = `Routine heartbeat check-in · ${meta.syncCount} syncs logged`;
        }
      }

      if ($("btn-live-approve-trigger")) {
        $("btn-live-approve-trigger").hidden = !(
          meta.stateCode === 0 && viewerIsGuardian && meta.guardianThreshold > 0
        );
      }
      if ($("btn-live-veto")) {
        $("btn-live-veto").hidden = !(meta.stateCode === 1 && meta.viewerIsGrantor);
      }
      if ($("btn-live-activate")) {
        $("btn-live-activate").hidden = !(vetoElapsed || unlockReached);
      }
      const canClaimNow = Boolean(
        meta.stateCode === 2 && meta.viewerIsBeneficiary && !meta.claimed[meta.viewerSlot]
      );
      const cachedClaimable = liveState.profileClaimableByKey.get(nextKey);
      const claimableBanner = $("live-claimable-banner");
      if (claimableBanner) {
        claimableBanner.hidden = !canClaimNow;
        if (canClaimNow) {
          const amtEl = $("live-claimable-amount");
          const subEl = $("live-claimable-sub");
          const checkBtn = $("btn-live-check-claimable");
          if (cachedClaimable) {
            if (amtEl) {
              amtEl.textContent = cachedClaimable.unfunded
                ? "You are about to claim: $0.00 cUSDCMock (safe unlocked with $0 deposited)"
                : cachedClaimable.raw === 0n
                  ? "You are about to claim: $0.00 cUSDCMock (0% privacy slot)"
                  : `You are about to claim: $${cachedClaimable.formatted} cUSDCMock`;
            }
            if (subEl) {
              subEl.textContent =
                cachedClaimable.raw > 0n
                  ? "Claiming transfers this encrypted cUSDCMock straight to your wallet. Afterwards you can unwrap it to plain USDCMock anytime."
                  : "Even 0% slots execute a real zero-masked claim so observers cannot tell who received funds.";
            }
            if (checkBtn && !checkBtn.dataset.origLabel) {
              checkBtn.textContent = "Refresh Claimable Amount";
            }
          } else {
            if (amtEl) amtEl.textContent = "Tap below to see your exact claimable amount before claiming";
            if (subEl) {
              subEl.textContent =
                "Free signature decrypts only your own share. Claimed funds arrive as encrypted cUSDCMock (unwrap anytime to plain USDCMock).";
            }
            if (checkBtn && !checkBtn.dataset.origLabel) {
              checkBtn.textContent = "Check Claimable Amount";
            }
          }
        }
      }
      if ($("btn-live-claim")) {
        $("btn-live-claim").hidden = !canClaimNow;
        if (canClaimNow && !$("btn-live-claim").dataset.origLabel) {
          $("btn-live-claim").textContent =
            cachedClaimable && cachedClaimable.raw > 0n
              ? `Claim $${cachedClaimable.formatted} cUSDCMock`
              : "Claim My Private Share";
        }
      }
      syncUnwrapButtons();
    };

    updateCountdown();
    if (liveState.unlockTimer) clearInterval(liveState.unlockTimer);
    liveState.unlockTimer = setInterval(updateCountdown, 1000);
  };

  const refreshLiveVaultMeta = async (overrideId = "") => {
    const vaultAddr = requireVaultAddress();
    const vaultId = overrideId || $("live-vault-id")?.value.trim() || liveState.vaultId || "1";
    const meta = await fetchLiveVaultState({
      vaultAddress: vaultAddr,
      vaultId,
      viewerAddress: liveState.account,
    });
    renderLiveVaultMeta(meta);
    return meta;
  };

  const handleSwitchChain = async () => {
    try {
      await switchToBscTestnet();
      liveState.chainId = BSC_TESTNET.chainIdDec;
      syncHeaderWalletUI();
      showToast("Switched to BNB Testnet");
      if (liveState.account) {
        await refreshLiveBalances();
        refreshMyVaultInbox({ silent: true }).catch(() => {});
      }
    } catch (err) {
      showToast(friendlyWalletError(err), { isError: true });
    }
  };

  const handleWalletConnect = async () => {
    try {
      const info = await connectWallet();
      liveState.account = info.address;
      liveState.chainId = info.chainIdDec;
      if ($("live-ben-0") && !$("live-ben-0").value.trim()) $("live-ben-0").value = info.address;
      if ($("live-g0") && !$("live-g0").value.trim()) $("live-g0").value = info.address;
      if ($("wallet-tbnb-out")) $("wallet-tbnb-out").textContent = formatTbnb(info.balanceWei);
      if ($("menu-wallet-tbnb")) $("menu-wallet-tbnb").textContent = formatTbnb(info.balanceWei);

      if (info.chainIdDec !== BSC_TESTNET.chainIdDec) {
        try {
          await switchToBscTestnet();
          liveState.chainId = BSC_TESTNET.chainIdDec;
        } catch {
          // Leave connected with Wrong Network pill so user can retry switching
        }
      }

      syncHeaderWalletUI();
      renderZeroSlotsDrawer();
      syncSetupCardUI();
      renderLiveInbox();
      updateClaimAlertBanner();
      updateClaimProfileScanBanner();
      showToast("Wallet connected");
      if (liveState.chainId === BSC_TESTNET.chainIdDec) {
        await refreshLiveBalances();
        if (liveState.claimMode && liveState.vaultId && liveState.vaultAddress) {
          await refreshLiveVaultMeta(liveState.vaultId).catch(() => {});
        }
        refreshMyVaultInbox({ silent: true }).catch(() => {});
      }
    } catch (err) {
      showToast(friendlyWalletError(err), { isError: true });
    }
  };

  const handleRevealCUsdc = async () => {
    setBtnBusy("btn-live-decrypt-cusdc", true, "Revealing...");
    setLiveProgress("live-setup-progress", "Sign the Zama decryption permit in your wallet...");
    try {
      const acct = requireConnectedAccount();
      const res = await decryptMyCUsdcBalance(acct);
      liveState.decryptedCUsdc = res.formatted;
      liveState.decryptedCUsdcRaw = res.raw;
      if ($("wallet-cusdc-out")) $("wallet-cusdc-out").textContent = `${res.formatted} cUSDCMock`;
      syncUnwrapButtons();
      showToast(`Private balance: ${res.formatted} cUSDCMock`);
    } catch (err) {
      showToast(friendlyWalletError(err), { isError: true });
    } finally {
      setLiveProgress("live-setup-progress", "");
      setBtnBusy("btn-live-decrypt-cusdc", false);
    }
  };

  const handleUnwrapCUsdc = async (overrideRaw = null, progressElId = "live-setup-progress") => {
    const acct = requireConnectedAccount();
    let amountRaw = overrideRaw;
    if (amountRaw === null || amountRaw === undefined) {
      setLiveProgress(progressElId, "Reading your private cUSDCMock balance before unwrapping...");
      const balRes = await decryptMyCUsdcBalance(acct);
      liveState.decryptedCUsdc = balRes.formatted;
      liveState.decryptedCUsdcRaw = balRes.raw;
      if ($("wallet-cusdc-out")) $("wallet-cusdc-out").textContent = `${balRes.formatted} cUSDCMock`;
      amountRaw = balRes.raw;
    }
    const rawBig = typeof amountRaw === "bigint" ? amountRaw : BigInt(String(amountRaw || "0"));
    if (rawBig <= 0n) {
      throw new Error("You have $0.00 cUSDCMock available to unwrap.");
    }
    const res = await unshieldConfidentialToUsdc(acct, rawBig, (stageMsg) => {
      setLiveProgress(progressElId, stageMsg);
    });
    liveState.decryptedCUsdc = null;
    liveState.decryptedCUsdcRaw = null;
    liveState.lastCUsdcHandle = "";
    pushLiveProof("Unwrap -> USDCMock", res.txHash, `${res.amountFormatted} plain USDCMock`);
    await refreshLiveBalances();
    showToast(`Unwrapped $${res.amountFormatted} cUSDCMock into plain USDCMock in your wallet!`);
    return res;
  };

  // Global Header Wallet & Network Events
  $("btn-header-wallet")?.addEventListener("click", (e) => {
    e.stopPropagation();
    if (!liveState.account) {
      handleWalletConnect();
    } else {
      const menu = $("header-wallet-menu");
      setHeaderWalletMenuOpen(Boolean(menu && menu.hidden));
    }
  });

  $("header-network-btn")?.addEventListener("click", () => {
    if (liveState.account && liveState.chainId !== BSC_TESTNET.chainIdDec) {
      handleSwitchChain();
    } else {
      showToast("Connected to BNB Smart Chain Testnet");
    }
  });

  $("menu-wallet-switch")?.addEventListener("click", () => {
    setHeaderWalletMenuOpen(false);
    handleSwitchChain();
  });
  $("menu-wallet-reveal")?.addEventListener("click", () => {
    setHeaderWalletMenuOpen(false);
    handleRevealCUsdc();
  });
  $("menu-wallet-copy")?.addEventListener("click", async () => {
    setHeaderWalletMenuOpen(false);
    if (!liveState.account) return;
    try {
      await navigator.clipboard.writeText(liveState.account);
      showToast(`Copied ${shortHex(liveState.account, 8, 6)}`);
    } catch {
      showToast("Copy unavailable in this browser", { isError: true });
    }
  });
  $("menu-wallet-refresh")?.addEventListener("click", () => {
    setHeaderWalletMenuOpen(false);
    refreshLiveBalances();
  });
  $("menu-wallet-disconnect")?.addEventListener("click", () => {
    setHeaderWalletMenuOpen(false);
    clearWalletDisplay("Wallet disconnected");
  });

  document.addEventListener("click", (e) => {
    if (!e.target.closest("#header-wallet-wrap")) {
      setHeaderWalletMenuOpen(false);
    }
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") setHeaderWalletMenuOpen(false);
  });

  $("btn-connect-wallet")?.addEventListener("click", handleWalletConnect);
  $("btn-switch-bsc")?.addEventListener("click", handleSwitchChain);
  $("btn-live-refresh-bal")?.addEventListener("click", () => refreshLiveBalances());
  $("btn-live-decrypt-cusdc")?.addEventListener("click", handleRevealCUsdc);
  $("btn-live-unwrap-cusdc")?.addEventListener("click", async () => {
    setBtnBusy("btn-live-unwrap-cusdc", true, "Unwrapping...");
    try {
      await handleUnwrapCUsdc(liveState.decryptedCUsdcRaw, "live-setup-progress");
    } catch (err) {
      showToast(friendlyWalletError(err), { isError: true });
    } finally {
      setLiveProgress("live-setup-progress", "");
      setBtnBusy("btn-live-unwrap-cusdc", false);
      syncUnwrapButtons();
    }
  });
  $("btn-live-unwrap-vault")?.addEventListener("click", async () => {
    setBtnBusy("btn-live-unwrap-vault", true, "Unwrapping...");
    try {
      await handleUnwrapCUsdc(null, "live-manage-progress");
    } catch (err) {
      showToast(friendlyWalletError(err), { isError: true });
    } finally {
      setLiveProgress("live-manage-progress", "");
      setBtnBusy("btn-live-unwrap-vault", false);
      syncUnwrapButtons();
    }
  });
  $("btn-live-toggle-setup")?.addEventListener("click", () => {
    liveState.setupExpanded = !liveState.setupExpanded;
    syncSetupCardUI();
  });

  if (typeof window !== "undefined" && window.ethereum?.on) {
    window.ethereum.on("accountsChanged", (accounts) => {
      resetZamaSession();
      liveState.decryptedCUsdc = null;
      liveState.decryptedCUsdcRaw = null;
      liveState.lastCUsdcHandle = "";
      liveState.notifiedKeys.clear();
      liveState.profileDecryptedByKey.clear();
      liveState.profileClaimableByKey.clear();
      clearLiveDecryptedResults();
      if (!accounts || accounts.length === 0) {
        clearWalletDisplay("Wallet disconnected");
      } else {
        liveState.account = accounts[0];
        if ($("live-ben-0") && !$("live-ben-0").value.trim()) $("live-ben-0").value = accounts[0];
        if ($("live-g0") && !$("live-g0").value.trim()) $("live-g0").value = accounts[0];
        syncHeaderWalletUI();
        renderZeroSlotsDrawer();
        renderLiveInbox();
        updateClaimAlertBanner();
        updateClaimProfileScanBanner();
        if (liveState.chainId === BSC_TESTNET.chainIdDec) {
          refreshLiveBalances();
          if (liveState.vaultId && liveState.vaultAddress) {
            refreshLiveVaultMeta().catch(() => {});
          }
          refreshMyVaultInbox({ silent: true }).catch(() => {});
        } else if ($("claim-profile-backdrop") && !$("claim-profile-backdrop").hidden) {
          renderClaimProfile();
        }
      }
    });
    window.ethereum.on("chainChanged", (chainHex) => {
      resetZamaSession();
      liveState.decryptedCUsdc = null;
      liveState.decryptedCUsdcRaw = null;
      liveState.lastCUsdcHandle = "";
      liveState.profileDecryptedByKey.clear();
      liveState.profileClaimableByKey.clear();
      const dec = Number.parseInt(chainHex, 16);
      if (Number.isFinite(dec)) {
        liveState.chainId = dec;
        syncHeaderWalletUI();
        updateClaimAlertBanner();
        updateClaimProfileScanBanner();
        if (dec === BSC_TESTNET.chainIdDec && liveState.account) {
          refreshLiveBalances();
          refreshMyVaultInbox({ silent: true }).catch(() => {});
        } else if ($("claim-profile-backdrop") && !$("claim-profile-backdrop").hidden) {
          renderClaimProfile();
        }
      }
    });
  }

  // Step 1: Deploy / Attach / Verify / Smart Prepare Test Dollars
  $("btn-verify-rpc")?.addEventListener("click", async () => {
    setBtnBusy("btn-verify-rpc", true, "Checking...");
    setLiveProgress("live-setup-progress", "Checking Zama contracts on BNB Testnet...");
    try {
      const checks = await Promise.all(
        ZAMA_BSC_TESTNET.map(async (c) => {
          const code = await rpcGetCode(c.address);
          return `${c.key}: ${code.length > 2 ? "ok" : "empty"}`;
        })
      );
      showToast(`Zama contracts verified (${checks.join(", ")})`);
    } catch (err) {
      showToast(friendlyWalletError(err), { isError: true });
    } finally {
      setLiveProgress("live-setup-progress", "");
      setBtnBusy("btn-verify-rpc", false);
    }
  });

  $("btn-live-deploy")?.addEventListener("click", async () => {
    setBtnBusy("btn-live-deploy", true, "Deploying...");
    setLiveProgress("live-setup-progress", "Confirm contract deployment in your wallet...");
    try {
      const acct = requireConnectedAccount();
      const res = await deploySilentWillVault(acct);
      liveState.vaultAddress = res.vaultAddress;
      liveState.profileDecryptedByKey.clear();
      liveState.profileClaimableByKey.clear();
      saveContractAddress(res.vaultAddress);
      if ($("custom-vault-address")) $("custom-vault-address").value = res.vaultAddress;
      pushLiveProof("Deploy SilentWillVault", res.txHash, `Contract ${shortHex(res.vaultAddress, 8, 6)}`);
      showToast(`Safe contract deployed (${shortHex(res.vaultAddress, 8, 6)})!`);
      await refreshLiveBalances();
      syncSetupCardUI();
      updateClaimProfileScanBanner();
      renderProofCard(proofData || PROOF_FALLBACK);
      refreshMyVaultInbox({ silent: true }).catch(() => {});
    } catch (err) {
      showToast(friendlyWalletError(err), { isError: true });
    } finally {
      setLiveProgress("live-setup-progress", "");
      setBtnBusy("btn-live-deploy", false);
    }
  });

  $("btn-live-use-shared")?.addEventListener("click", async () => {
    const sharedAddr = getCanonicalSharedContract();
    if (!isValidAddress(sharedAddr)) {
      const adv = $("live-advanced-drawer");
      if (adv) adv.open = true;
      $("btn-live-deploy")?.focus();
      showToast(
        "Open Advanced Contract Options below to deploy your own contract or attach a deployed Chain 97 address."
      );
      return;
    }
    setBtnBusy("btn-live-use-shared", true, "Attaching...");
    setLiveProgress("live-setup-progress", "Verifying shared SilentWillVault bytecode on BNB Testnet...");
    try {
      const code = await rpcGetCode(sharedAddr);
      if (!code || code.length <= 2) {
        throw new Error(`No bytecode found at shared contract ${shortHex(sharedAddr, 8, 6)}.`);
      }
      liveState.vaultAddress = sharedAddr;
      liveState.profileDecryptedByKey.clear();
      liveState.profileClaimableByKey.clear();
      saveContractAddress("");
      if ($("custom-vault-address")) $("custom-vault-address").value = sharedAddr;
      syncSetupCardUI();
      updateClaimProfileScanBanner();
      renderProofCard(proofData || PROOF_FALLBACK);
      showToast(`Attached Shared Demo Vault Contract (${shortHex(sharedAddr, 8, 6)})`);
      if (liveState.account && liveState.chainId === BSC_TESTNET.chainIdDec) {
        await refreshLiveBalances();
        refreshMyVaultInbox({ silent: true }).catch(() => {});
      }
    } catch (err) {
      showToast(friendlyWalletError(err), { isError: true });
    } finally {
      setLiveProgress("live-setup-progress", "");
      setBtnBusy("btn-live-use-shared", false);
    }
  });

  $("btn-save-vault-addr")?.addEventListener("click", async () => {
    const addr = $("custom-vault-address")?.value.trim() || "";
    if (!isValidAddress(addr)) {
      showToast("Enter a valid 42-character 0x contract address", { isError: true });
      return;
    }
    try {
      const code = await rpcGetCode(addr);
      if (code.length > 2) {
        liveState.vaultAddress = addr;
        liveState.profileDecryptedByKey.clear();
        liveState.profileClaimableByKey.clear();
        saveContractAddress(addr);
        showToast(`Attached contract ${shortHex(addr, 8, 6)}`);
        syncSetupCardUI();
        updateClaimProfileScanBanner();
        renderProofCard(proofData || PROOF_FALLBACK);
        if (liveState.account && liveState.chainId === BSC_TESTNET.chainIdDec) {
          await refreshLiveBalances();
          refreshMyVaultInbox({ silent: true }).catch(() => {});
        }
      } else {
        showToast(`No contract found at ${shortHex(addr, 8, 6)}`, { isError: true });
      }
    } catch (err) {
      showToast(friendlyWalletError(err), { isError: true });
    }
  });

  document.querySelectorAll("[data-live-prep]").forEach((chip) => {
    chip.addEventListener("click", () => {
      liveState.prepAmount = chip.dataset.livePrep || "500";
      document.querySelectorAll("[data-live-prep]").forEach((c) => {
        c.classList.toggle("is-active", c === chip);
      });
      const btn = $("btn-live-prepare-dollars");
      if (btn && !btn.dataset.origLabel) {
        btn.textContent = `Mint & Wrap Free cUSDCMock (${formatPrepDollarLabel(liveState.prepAmount)})`;
      }
    });
  });

  $("btn-live-prepare-dollars")?.addEventListener("click", async () => {
    setBtnBusy("btn-live-prepare-dollars", true, "Preparing...");
    try {
      const acct = requireConnectedAccount();
      setLiveProgress("live-setup-progress", "Checking your current balances and approval...");
      const bal = await readLiveBalances(acct, liveState.vaultAddress);
      const targetHuman = String(liveState.prepAmount || "500");
      const targetRaw = BigInt(Math.round(Number(targetHuman))) * 1_000_000n;
      const needOp = Boolean(liveState.vaultAddress) && !bal.isOperator;
      // CRITICAL: Never skip wrapping based on a non-zero cUsdcHandle!
      // In ERC-7984 FHEVM, a spent ($0.00) confidential balance still has a non-zero handle.
      const needMint = bal.usdcRaw < targetRaw;
      const needShield = true;

      const stepsDone = [];
      if (needMint) {
        setLiveProgress("live-setup-progress", `Minting ${formatPrepDollarLabel(targetHuman)} free USDCMock...`);
        const res = await mintUsdcMock(acct, targetHuman);
        pushLiveProof("Mint USDCMock", res.txHash, `${res.amountFormatted} USDCMock`);
        stepsDone.push("minted");
      }
      if (needShield) {
        setLiveProgress("live-setup-progress", `Wrapping ${formatPrepDollarLabel(targetHuman)} into private cUSDCMock...`);
        const res = await shieldUsdcToConfidential(acct, targetHuman);
        pushLiveProof("Shield -> cUSDCMock", res.txHash, `${res.amountFormatted} cUSDCMock`);
        stepsDone.push("wrapped");
      }
      if (needOp) {
        setLiveProgress("live-setup-progress", "Authorizing your safe contract (confirm in wallet)...");
        const res = await authorizeVaultOperator(acct, liveState.vaultAddress, 30);
        pushLiveProof("setOperator(vault, 30d)", res.txHash, shortHex(liveState.vaultAddress, 8, 6));
        stepsDone.push("approved");
      }

      liveState.decryptedCUsdc = null;
      liveState.decryptedCUsdcRaw = null;
      liveState.lastCUsdcHandle = "";
      await refreshLiveBalances();
      if (!liveState.vaultAddress) {
        showToast("Test dollars ready! Attach or deploy a Safe Contract next.");
      } else {
        showToast(`Ready! Completed: ${stepsDone.join(", ")} (${formatPrepDollarLabel(targetHuman)} cUSDCMock)`);
      }
    } catch (err) {
      showToast(friendlyWalletError(err), { isError: true });
    } finally {
      setLiveProgress("live-setup-progress", "");
      setBtnBusy("btn-live-prepare-dollars", false);
    }
  });

  // Step 2: Smart Safe Builder
  $("live-deposit-amount")?.addEventListener("input", syncLiveDepositLabel);
  document.querySelectorAll("[data-live-deposit]").forEach((chip) => {
    chip.addEventListener("click", () => {
      if ($("live-deposit-amount")) $("live-deposit-amount").value = chip.dataset.liveDeposit;
      syncLiveDepositLabel();
    });
  });

  document.querySelectorAll("[data-live-recipients]").forEach((btn) => {
    btn.addEventListener("click", () => {
      liveState.recipientCount = Math.max(1, Math.min(4, Number(btn.dataset.liveRecipients) || 2));
      syncLiveRecipientUI({ rebalance: true });
    });
  });

  [0, 1, 2, 3].forEach((i) => {
    $(`live-pct-${i}`)?.addEventListener("input", updateLiveSplitSum);
    $(`live-ben-${i}`)?.addEventListener("input", renderZeroSlotsDrawer);
    $(`live-edit-pct-${i}`)?.addEventListener("input", updateLiveEditSplitSum);
  });

  document.querySelectorAll("[data-live-guardians]").forEach((btn) => {
    btn.addEventListener("click", () => {
      liveState.guardianCount = Math.max(0, Math.min(3, Number(btn.dataset.liveGuardians)));
      syncLiveGuardianUI();
    });
  });

  document.querySelectorAll("[data-unlock-sec]").forEach((chip) => {
    chip.addEventListener("click", () => {
      liveState.unlockSeconds = Number(chip.dataset.unlockSec) || 60;
      syncLiveGuardianUI();
    });
  });

  document.querySelectorAll("[data-veto-sec]").forEach((chip) => {
    chip.addEventListener("click", () => {
      liveState.vetoSeconds = Number(chip.dataset.vetoSec) || 30;
      syncLiveGuardianUI();
    });
  });

  const ensureSufficientCUsdcForDeposit = async (acct, vaultAddr, depositAmt, progressElId) => {
    const depositNum = Number(depositAmt);
    if (!Number.isFinite(depositNum) || depositNum <= 0) {
      throw new Error("Enter a positive dollar amount to lock.");
    }
    const depositRaw = BigInt(Math.round(depositNum * 1_000_000));
    setLiveProgress(progressElId, "Verifying your real cUSDCMock balance before locking...");
    const bal = await readLiveBalances(acct, vaultAddr);
    const liveHandle = String(bal.cUsdcHandle || "").toLowerCase();
    if (/^0x0+$/.test(liveHandle)) {
      throw new Error(
        "Your wallet has $0.00 private cUSDCMock. Click 'Mint & Wrap Free cUSDCMock' in Step 1 first so your safe never locks $0."
      );
    }
    if (liveState.decryptedCUsdcRaw === null || liveHandle !== liveState.lastCUsdcHandle) {
      setLiveProgress(progressElId, "Sign once (free) to confirm you have enough private cUSDCMock...");
      const dec = await decryptMyCUsdcBalance(acct);
      liveState.lastCUsdcHandle = liveHandle;
      liveState.decryptedCUsdc = dec.formatted;
      liveState.decryptedCUsdcRaw = dec.raw;
      if ($("wallet-cusdc-out")) $("wallet-cusdc-out").textContent = `${dec.formatted} cUSDCMock`;
      syncUnwrapButtons();
    }
    if (liveState.decryptedCUsdcRaw < depositRaw) {
      throw new Error(
        `Your wallet only has $${liveState.decryptedCUsdc} cUSDCMock, which is less than $${depositNum.toFixed(2)}. Click 'Mint & Wrap Free cUSDCMock' in Step 1 first so your safe never locks $0.`
      );
    }
    return depositRaw;
  };

  $("btn-live-create-and-lock")?.addEventListener("click", async () => {
    setBtnBusy("btn-live-create-and-lock", true, "Working...");
    let createdVaultId = "";
    try {
      const acct = requireConnectedAccount();
      const vaultAddr = requireVaultAddress();
      const beneficiaries = buildLiveBeneficiaries();
      const weightsBps = getDraftLiveWeightsBps();
      const depositAmt = $("live-deposit-amount")?.value || "100";
      const depositNum = Number(depositAmt);
      if (!Number.isFinite(depositNum) || depositNum <= 0) {
        throw new Error("Enter a positive dollar amount to lock.");
      }
      const splitIsValid = weightsBps.reduce((a, b) => a + b, 0) === 10000;
      if (!splitIsValid) {
        showToast("Split does not equal 100%: contract will safely default to [100%, 0%, 0%, 0%].");
      }

      let guardians = [];
      let guardianThreshold = 0;
      let unlockDelaySeconds = 0;
      let vetoWindow = 0;
      if (liveState.guardianCount === 0) {
        unlockDelaySeconds = liveState.unlockSeconds;
      } else {
        const seenG = new Set();
        for (let i = 0; i < liveState.guardianCount; i++) {
          const g = $(`live-g${i}`)?.value.trim() || "";
          if (!isValidLiveAddress(g)) {
            throw new Error(`Enter a valid 0x wallet address for Guardian ${i + 1}.`);
          }
          if (seenG.has(g.toLowerCase())) {
            throw new Error(`Each guardian needs a unique address (duplicate at Guardian ${i + 1}).`);
          }
          seenG.add(g.toLowerCase());
          guardians.push(g);
        }
        guardianThreshold = Math.min(liveState.guardianCount, Math.max(1, liveState.guardianThreshold));
        vetoWindow = liveState.vetoSeconds;
      }

      // Real-money safety guard: verify decrypted cUSDCMock >= depositAmt BEFORE creating vault
      await ensureSufficientCUsdcForDeposit(acct, vaultAddr, depositAmt, "live-create-progress");

      // Persist any typed local nicknames strictly to browser localStorage (NEVER sent onchain)
      for (let i = 0; i < liveState.recipientCount; i++) {
        const nick = $(`live-ben-name-${i}`)?.value || "";
        if (sanitizeNickname(nick) && isValidLiveAddress(beneficiaries[i])) {
          setWalletNickname(beneficiaries[i], nick);
        }
      }
      for (let i = 0; i < guardians.length; i++) {
        const nick = $(`live-g-name-${i}`)?.value || "";
        if (sanitizeNickname(nick) && isValidLiveAddress(guardians[i])) {
          setWalletNickname(guardians[i], nick);
        }
      }

      setFheStepper("live-fhe-stepper", 0);
      setLiveProgress("live-create-progress", "Step 1 of 2: Initializing Zama FHE...");
      const created = await createEncryptedVault({
        walletAddress: acct,
        vaultAddress: vaultAddr,
        presetType: Number($("live-preset-type")?.value || 0),
        beneficiaries,
        guardians,
        guardianThreshold,
        unlockTime: 0,
        unlockDelaySeconds,
        inactivityPeriod: 0,
        vetoWindow,
        weightsBps,
        onStage: (msg, stageIdx) => {
          if (typeof stageIdx === "number") setFheStepper("live-fhe-stepper", stageIdx);
          setLiveProgress("live-create-progress", `Step 1 of 2: ${msg}`);
        },
      });

      createdVaultId = created.vaultId;
      liveState.vaultId = created.vaultId;
      liveState.loadedVaultKey = `${vaultAddr.toLowerCase()}:${created.vaultId}`;
      clearLiveDecryptedResults();
      if ($("live-vault-id")) $("live-vault-id").value = created.vaultId;
      const effectiveBps = splitIsValid ? weightsBps : [10000, 0, 0, 0];
      for (let i = 0; i < 4; i++) {
        if ($(`live-edit-pct-${i}`)) $(`live-edit-pct-${i}`).value = String(effectiveBps[i] / 100);
      }
      updateLiveEditSplitSum();
      pushLiveProof(
        `createVault #${created.vaultId}`,
        created.txHash,
        `Encrypted 4 slots (${effectiveBps.map((w) => `${w / 100}%`).join(" / ")})`
      );
      renderProofCard(proofData || PROOF_FALLBACK);
      if ($("live-step-manage")) $("live-step-manage").hidden = false;
      if ($("live-manage-title")) $("live-manage-title").textContent = `3. Vault #${created.vaultId}`;
      if ($("live-finish-deposit-bar")) $("live-finish-deposit-bar").hidden = false;

      try {
        setFheStepper("live-fhe-stepper", 1);
        setLiveProgress("live-create-progress", `Step 2 of 2: Locking ${formatPrepDollarLabel(depositAmt)} privately...`);
        const dep = await depositEncryptedToVault({
          walletAddress: acct,
          vaultAddress: vaultAddr,
          vaultId: created.vaultId,
          amountHuman: depositAmt,
          onStage: (msg, stageIdx) => {
            if (typeof stageIdx === "number") setFheStepper("live-fhe-stepper", stageIdx);
            setLiveProgress("live-create-progress", `Step 2 of 2: ${msg}`);
          },
        });
        liveState.decryptedCUsdc = null;
        liveState.decryptedCUsdcRaw = null;
        liveState.lastCUsdcHandle = "";
        if (dep.operatorTxHash) {
          pushLiveProof("setOperator(vault, 30d)", dep.operatorTxHash, shortHex(vaultAddr, 8, 6));
        }
        pushLiveProof(`deposit #${created.vaultId}`, dep.txHash, `Handle ${shortHex(dep.encryptedHandle, 8, 6)}`);
        if ($("live-finish-deposit-bar")) $("live-finish-deposit-bar").hidden = true;
        showToast(`Safe #${created.vaultId} created and funded with $${dep.amountFormatted} cUSDCMock!`);
      } catch (depErr) {
        if ($("live-finish-deposit-bar")) $("live-finish-deposit-bar").hidden = false;
        showToast(`Safe #${created.vaultId} created. Tap Finish Deposit Now whenever you are ready.`);
        console.warn("Deposit step skipped or failed:", depErr);
      }

      await refreshLiveBalances();
      await refreshLiveVaultMeta(created.vaultId).catch(() => {});
      refreshMyVaultInbox({ silent: true }).catch(() => {});
      $("live-step-manage")?.scrollIntoView({ behavior: "smooth", block: "nearest" });
    } catch (err) {
      if (!createdVaultId) {
        showToast(friendlyWalletError(err), { isError: true });
      }
    } finally {
      setFheStepper("live-fhe-stepper", -1);
      setLiveProgress("live-create-progress", "");
      setBtnBusy("btn-live-create-and-lock", false);
    }
  });

  $("btn-live-load-vault")?.addEventListener("click", async () => {
    setBtnBusy("btn-live-load-vault", true, "Loading...");
    setLiveProgress("live-create-progress", "Loading vault state from BNB Testnet...");
    try {
      const vaultId = $("live-vault-id")?.value.trim() || "1";
      await refreshLiveVaultMeta(vaultId);
      showToast(`Loaded Vault #${vaultId}`);
      $("live-step-manage")?.scrollIntoView({ behavior: "smooth", block: "nearest" });
    } catch (err) {
      showToast(friendlyWalletError(err), { isError: true });
    } finally {
      setLiveProgress("live-create-progress", "");
      setBtnBusy("btn-live-load-vault", false);
    }
  });

  // Step 3: Manage & Claim Safe
  $("btn-live-finish-deposit")?.addEventListener("click", async () => {
    setBtnBusy("btn-live-finish-deposit", true, "Depositing...");
    try {
      const acct = requireConnectedAccount();
      const vaultAddr = requireVaultAddress();
      const vaultId = liveState.vaultId || $("live-vault-id")?.value.trim() || "1";
      const amt = $("live-deposit-amount")?.value || "100";
      await ensureSufficientCUsdcForDeposit(acct, vaultAddr, amt, "live-manage-progress");
      setFheStepper("live-manage-fhe-stepper", 0);
      const dep = await depositEncryptedToVault({
        walletAddress: acct,
        vaultAddress: vaultAddr,
        vaultId,
        amountHuman: amt,
        onStage: (msg, stageIdx) => {
          if (typeof stageIdx === "number") setFheStepper("live-manage-fhe-stepper", stageIdx);
          setLiveProgress("live-manage-progress", msg);
        },
      });
      liveState.decryptedCUsdc = null;
      liveState.decryptedCUsdcRaw = null;
      liveState.lastCUsdcHandle = "";
      if ($("live-finish-deposit-bar")) $("live-finish-deposit-bar").hidden = true;
      if (dep.operatorTxHash) {
        pushLiveProof("setOperator(vault, 30d)", dep.operatorTxHash, shortHex(vaultAddr, 8, 6));
      }
      pushLiveProof(`deposit #${vaultId}`, dep.txHash, `Handle ${shortHex(dep.encryptedHandle, 8, 6)}`);
      showToast(`Deposited $${dep.amountFormatted} cUSDCMock into Vault #${vaultId}`);
      await refreshLiveBalances();
      await refreshLiveVaultMeta(vaultId).catch(() => {});
    } catch (err) {
      showToast(friendlyWalletError(err), { isError: true });
    } finally {
      setFheStepper("live-manage-fhe-stepper", -1);
      setLiveProgress("live-manage-progress", "");
      setBtnBusy("btn-live-finish-deposit", false);
    }
  });

  $("btn-live-refresh-vault")?.addEventListener("click", async () => {
    setBtnBusy("btn-live-refresh-vault", true, "Refreshing...");
    try {
      await refreshLiveVaultMeta();
      showToast("Vault state updated");
    } catch (err) {
      showToast(friendlyWalletError(err), { isError: true });
    } finally {
      setBtnBusy("btn-live-refresh-vault", false);
    }
  });

  $("btn-live-sync-trust")?.addEventListener("click", async () => {
    setBtnBusy("btn-live-sync-trust", true, "Saving...");
    try {
      const acct = requireConnectedAccount();
      const vaultAddr = requireVaultAddress();
      const vaultId = liveState.vaultId || $("live-vault-id")?.value.trim() || "1";
      const weightsBps = getEditLiveWeightsBps();
      const bens = liveState.vaultMeta?.beneficiaries || [];
      for (let i = 0; i < 4; i++) {
        if (bens[i] && isBurnPlaceholder(bens[i]) && weightsBps[i] > 0) {
          throw new Error(`Unused privacy slot ${i + 1} is locked at 0% and cannot receive funds.`);
        }
      }
      setFheStepper("live-manage-fhe-stepper", 0);
      const res = await syncLiveTrust({
        walletAddress: acct,
        vaultAddress: vaultAddr,
        vaultId,
        weightsBps,
        onStage: (msg, stageIdx) => {
          if (typeof stageIdx === "number") setFheStepper("live-manage-fhe-stepper", stageIdx);
          setLiveProgress("live-manage-progress", msg);
        },
      });
      clearLiveDecryptedResults();
      pushLiveProof(`syncTrust #${vaultId}`, res.txHash, "4 re-encrypted slots (identical public event)");
      renderProofCard(proofData || PROOF_FALLBACK);
      showToast(`Secret split saved on Vault #${vaultId}`);
      await refreshLiveVaultMeta(vaultId).catch(() => {});
    } catch (err) {
      showToast(friendlyWalletError(err), { isError: true });
    } finally {
      setFheStepper("live-manage-fhe-stepper", -1);
      setLiveProgress("live-manage-progress", "");
      setBtnBusy("btn-live-sync-trust", false);
    }
  });

  $("btn-live-veto")?.addEventListener("click", async () => {
    setBtnBusy("btn-live-veto", true, "Cancelling...");
    try {
      const acct = requireConnectedAccount();
      const vaultAddr = requireVaultAddress();
      const vaultId = liveState.vaultId || $("live-vault-id")?.value.trim() || "1";
      setFheStepper("live-manage-fhe-stepper", 0);
      // Sending [0,0,0,0] triggers veto reset while FHE.select preserves prior encrypted splits untouched.
      const res = await syncLiveTrust({
        walletAddress: acct,
        vaultAddress: vaultAddr,
        vaultId,
        weightsBps: [0, 0, 0, 0],
        onStage: (msg, stageIdx) => {
          if (typeof stageIdx === "number") setFheStepper("live-manage-fhe-stepper", stageIdx);
          setLiveProgress("live-manage-progress", msg);
        },
      });
      clearLiveDecryptedResults();
      pushLiveProof(`veto via syncTrust #${vaultId}`, res.txHash, "Trigger cancelled, splits preserved");
      renderProofCard(proofData || PROOF_FALLBACK);
      showToast(`Emergency unlock cancelled on Vault #${vaultId}`);
      await refreshLiveVaultMeta(vaultId).catch(() => {});
      refreshMyVaultInbox({ silent: true }).catch(() => {});
    } catch (err) {
      showToast(friendlyWalletError(err), { isError: true });
    } finally {
      setFheStepper("live-manage-fhe-stepper", -1);
      setLiveProgress("live-manage-progress", "");
      setBtnBusy("btn-live-veto", false);
    }
  });

  $("btn-live-checkin")?.addEventListener("click", async () => {
    setBtnBusy("btn-live-checkin", true, "Checking in...");
    try {
      const acct = requireConnectedAccount();
      const vaultAddr = requireVaultAddress();
      const vaultId = liveState.vaultId || $("live-vault-id")?.value.trim() || "1";
      setFheStepper("live-manage-fhe-stepper", 0);
      // Sending [0,0,0,0] logs an identical syncTrust() heartbeat while FHE.select preserves encrypted splits untouched.
      const res = await syncLiveTrust({
        walletAddress: acct,
        vaultAddress: vaultAddr,
        vaultId,
        weightsBps: [0, 0, 0, 0],
        onStage: (msg, stageIdx) => {
          if (typeof stageIdx === "number") setFheStepper("live-manage-fhe-stepper", stageIdx);
          setLiveProgress("live-manage-progress", msg);
        },
      });
      clearLiveDecryptedResults();
      pushLiveProof(`check-in via syncTrust #${vaultId}`, res.txHash, "Heartbeat check-in, splits preserved");
      renderProofCard(proofData || PROOF_FALLBACK);
      showToast(`Checked in on Vault #${vaultId} via syncTrust()`);
      await refreshLiveVaultMeta(vaultId).catch(() => {});
      refreshMyVaultInbox({ silent: true }).catch(() => {});
    } catch (err) {
      showToast(friendlyWalletError(err), { isError: true });
    } finally {
      setFheStepper("live-manage-fhe-stepper", -1);
      setLiveProgress("live-manage-progress", "");
      setBtnBusy("btn-live-checkin", false);
    }
  });

  $("btn-live-ics")?.addEventListener("click", () => {
    const vaultId = liveState.vaultId || $("live-vault-id")?.value.trim() || "1";
    const meta = liveState.vaultMeta;
    let dueDate = null;
    if (meta && meta.unlockTime > 0) {
      const targetMs = Math.max(Date.now() + 3600 * 1000, meta.unlockTime * 1000 - 24 * 3600 * 1000);
      dueDate = new Date(targetMs);
    }
    downloadCheckInIcs({
      mode: "live",
      vaultId,
      contractAddr: liveState.vaultAddress,
      dueDate,
    });
  });

  $("btn-live-claim-kit")?.addEventListener("click", () => {
    const vaultId = liveState.vaultId || $("live-vault-id")?.value.trim() || "1";
    openEmergencyClaimKit({
      mode: "live",
      vaultId,
      contractAddr: liveState.vaultAddress,
    });
  });

  $("btn-live-approve-trigger")?.addEventListener("click", async () => {
    setBtnBusy("btn-live-approve-trigger", true, "Approving...");
    setLiveProgress("live-manage-progress", "Confirm emergency unlock approval in your wallet...");
    try {
      const acct = requireConnectedAccount();
      const vaultAddr = requireVaultAddress();
      const vaultId = liveState.vaultId || $("live-vault-id")?.value.trim() || "1";
      const res = await approveLiveTrigger({ walletAddress: acct, vaultAddress: vaultAddr, vaultId });
      pushLiveProof(`approveTrigger #${vaultId}`, res.txHash, "Guardian quorum vote");
      showToast(`Guardian approval recorded on Vault #${vaultId}`);
      await refreshLiveVaultMeta(vaultId).catch(() => {});
      refreshMyVaultInbox({ silent: true }).catch(() => {});
    } catch (err) {
      showToast(friendlyWalletError(err), { isError: true });
    } finally {
      setLiveProgress("live-manage-progress", "");
      setBtnBusy("btn-live-approve-trigger", false);
    }
  });

  $("btn-live-activate")?.addEventListener("click", async () => {
    setBtnBusy("btn-live-activate", true, "Unlocking...");
    setLiveProgress("live-manage-progress", "Confirm unlock in your wallet to compute exact private shares...");
    try {
      const acct = requireConnectedAccount();
      const vaultAddr = requireVaultAddress();
      const vaultId = liveState.vaultId || $("live-vault-id")?.value.trim() || "1";
      const res = await activateLiveVault({ walletAddress: acct, vaultAddress: vaultAddr, vaultId });
      clearLiveDecryptedResults();
      pushLiveProof(`activateVault #${vaultId}`, res.txHash, "Homomorphic shares finalized");
      showToast(`Vault #${vaultId} unlocked! Claims are ready.`);
      await refreshLiveVaultMeta(vaultId).catch(() => {});
      refreshMyVaultInbox({ silent: true }).catch(() => {});
    } catch (err) {
      showToast(friendlyWalletError(err), { isError: true });
    } finally {
      setLiveProgress("live-manage-progress", "");
      setBtnBusy("btn-live-activate", false);
    }
  });

  $("btn-live-check-claimable")?.addEventListener("click", async () => {
    setBtnBusy("btn-live-check-claimable", true, "Decrypting...");
    setLiveProgress("live-manage-progress", "Sign once (free) to reveal your exact claimable amount...");
    try {
      const acct = requireConnectedAccount();
      const vaultAddr = requireVaultAddress();
      const vaultId = liveState.vaultId || $("live-vault-id")?.value.trim() || "1";
      const res = await decryptClaimableShare({
        walletAddress: acct,
        vaultAddress: vaultAddr,
        vaultId,
      });
      const key = `${vaultAddr.toLowerCase()}:${vaultId}`;
      liveState.profileClaimableByKey.set(key, res);
      if (liveState.vaultMeta) renderLiveVaultMeta(liveState.vaultMeta);
      showToast(`Claimable amount on Vault #${vaultId}: $${res.formatted} cUSDCMock`);
    } catch (err) {
      showToast(friendlyWalletError(err), { isError: true });
    } finally {
      setLiveProgress("live-manage-progress", "");
      setBtnBusy("btn-live-check-claimable", false);
      if (liveState.vaultMeta) renderLiveVaultMeta(liveState.vaultMeta);
    }
  });

  $("btn-live-claim")?.addEventListener("click", async () => {
    setBtnBusy("btn-live-claim", true, "Claiming...");
    setLiveProgress("live-manage-progress", "Confirm private claim in your wallet...");
    try {
      const acct = requireConnectedAccount();
      const vaultAddr = requireVaultAddress();
      const vaultId = liveState.vaultId || $("live-vault-id")?.value.trim() || "1";
      const res = await claimLiveShare({ walletAddress: acct, vaultAddress: vaultAddr, vaultId });
      const key = `${vaultAddr.toLowerCase()}:${vaultId}`;
      liveState.decryptedCUsdc = null;
      liveState.decryptedCUsdcRaw = null;
      liveState.lastCUsdcHandle = "";
      liveState.profileClaimableByKey.delete(key);
      liveState.profileDecryptedByKey.delete(key);
      clearLiveDecryptedResults();
      pushLiveProof(`claim #${vaultId}`, res.txHash, "Zero-masked ERC-7984 transfer");
      renderProofCard(proofData || PROOF_FALLBACK);
      showToast("Claim confirmed! Your private cUSDCMock arrived. Tap Reveal or Unwrap to plain USDCMock.");
      await refreshLiveBalances();
      await refreshLiveVaultMeta(vaultId).catch(() => {});
      refreshMyVaultInbox({ silent: true }).catch(() => {});
    } catch (err) {
      showToast(friendlyWalletError(err), { isError: true });
    } finally {
      setLiveProgress("live-manage-progress", "");
      setBtnBusy("btn-live-claim", false);
    }
  });

  $("btn-live-decrypt-vault")?.addEventListener("click", async () => {
    setBtnBusy("btn-live-decrypt-vault", true, "Revealing...");
    try {
      const acct = requireConnectedAccount();
      const vaultAddr = requireVaultAddress();
      const meta = await refreshLiveVaultMeta();
      setLiveProgress("live-manage-progress", "Sign the Zama decryption permit in your wallet...");
      const results = await decryptLiveVaultState({
        walletAddress: acct,
        vaultAddress: vaultAddr,
        vaultState: meta,
      });

      const host = $("live-decrypted-results");
      if (host) {
        host.textContent = "";
        results.forEach((item) => {
          const row = document.createElement("div");
          row.className = "kv-row";
          const key = document.createElement("span");
          key.className = "kv-key";
          key.textContent = `${decorateDecryptLabel(item.label, meta)} (${shortHex(item.handle, 6, 4)})`;
          const val = document.createElement("span");
          val.className = "kv-val tabular";
          val.textContent = item.display;
          row.append(key, val);
          host.appendChild(row);
        });
        host.hidden = false;
      }
      showToast(`Revealed ${results.length} private value(s)`);
    } catch (err) {
      showToast(friendlyWalletError(err), { isError: true });
    } finally {
      setLiveProgress("live-manage-progress", "");
      setBtnBusy("btn-live-decrypt-vault", false);
    }
  });

  $("btn-live-copy-link")?.addEventListener("click", async () => {
    const vaultAddr = liveState.vaultAddress;
    const vaultId = liveState.vaultId || $("live-vault-id")?.value.trim() || "";
    if (!isValidLiveAddress(vaultAddr) || !/^[1-9]\d*$/.test(String(vaultId))) {
      showToast("Create or load a safe first to copy its link.", { isError: true });
      return;
    }
    const link = `${window.location.origin}/app?contract=${vaultAddr}&vault=${encodeURIComponent(vaultId)}`;
    try {
      await navigator.clipboard.writeText(link);
      showToast(`Copied privacy-safe link for Vault #${vaultId} (no wallet addresses included)`);
    } catch {
      showToast("Copy unavailable in this browser", { isError: true });
    }
  });

  $("btn-inbox-connect")?.addEventListener("click", () => handleWalletConnect());
  $("btn-inbox-rescan")?.addEventListener("click", async () => {
    setBtnBusy("btn-inbox-rescan", true, "Scanning...");
    try {
      await refreshMyVaultInbox({ silent: false });
    } catch (err) {
      showToast(friendlyWalletError(err), { isError: true });
    } finally {
      setBtnBusy("btn-inbox-rescan", false);
    }
  });
  $("btn-inbox-show-creator")?.addEventListener("click", () => {
    liveState.showCreatorInClaimMode = true;
    syncClaimModeLayout();
    $("live-step-setup")?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  });

  // Step 2: Bidirectional local nickname <-> wallet address sync (strictly localStorage only)
  for (let i = 0; i < 4; i++) {
    const nameEl = $(`live-ben-name-${i}`);
    const addrEl = $(`live-ben-${i}`);
    nameEl?.addEventListener("input", () => {
      const addr = addrEl?.value.trim() || "";
      if (isValidLiveAddress(addr)) {
        setWalletNickname(addr, nameEl.value);
        if (liveState.vaultMeta) renderLiveVaultMeta(liveState.vaultMeta);
      }
    });
    addrEl?.addEventListener("input", () => {
      const addr = addrEl.value.trim();
      if (!isValidLiveAddress(addr)) return;
      const typed = sanitizeNickname(nameEl?.value || "");
      const saved = getWalletNickname(addr);
      if (typed && !saved) {
        setWalletNickname(addr, typed);
      } else if (nameEl && saved) {
        nameEl.value = saved;
      }
    });
  }

  for (let i = 0; i < 3; i++) {
    const nameEl = $(`live-g-name-${i}`);
    const addrEl = $(`live-g${i}`);
    nameEl?.addEventListener("input", () => {
      const addr = addrEl?.value.trim() || "";
      if (isValidLiveAddress(addr)) {
        setWalletNickname(addr, nameEl.value);
        if (liveState.vaultMeta) renderLiveVaultMeta(liveState.vaultMeta);
      }
    });
    addrEl?.addEventListener("input", () => {
      const addr = addrEl.value.trim();
      if (!isValidLiveAddress(addr)) return;
      const typed = sanitizeNickname(nameEl?.value || "");
      const saved = getWalletNickname(addr);
      if (typed && !saved) {
        setWalletNickname(addr, typed);
      } else if (nameEl && saved) {
        nameEl.value = saved;
      }
    });
  }

  // Step 3: Inline pencil rename buttons inside Quietly Change Secret Percentages (reusable across edits)
  const bindLiveEditNick = (i) => {
    $(`btn-live-edit-nick-${i}`)?.addEventListener("click", () => {
      const meta = liveState.vaultMeta;
      const ben = meta?.beneficiaries?.[i] || "";
      const labelEl = $(`live-edit-label-${i}`);
      const wrapEl = labelEl?.parentElement;
      if (!wrapEl || !isValidLiveAddress(ben)) return;
      openInlineNickEditor(wrapEl, ben, `Person ${i + 1}`, () => {
        wrapEl.replaceChildren();
        const freshLabel = document.createElement("span");
        freshLabel.className = "field-label";
        freshLabel.id = `live-edit-label-${i}`;
        freshLabel.textContent = formatWalletLabel(ben, `Person ${i + 1}`);
        const freshBtn = document.createElement("button");
        freshBtn.type = "button";
        freshBtn.className = "nick-edit-btn";
        freshBtn.id = `btn-live-edit-nick-${i}`;
        freshBtn.title = "Rename locally";
        freshBtn.setAttribute("aria-label", `Rename Person ${i + 1} locally`);
        freshBtn.textContent = "✎";
        wrapEl.append(freshLabel, freshBtn);
        bindLiveEditNick(i);
        if (liveState.vaultMeta) renderLiveVaultMeta(liveState.vaultMeta);
      });
    });
  };
  for (let i = 0; i < 4; i++) bindLiveEditNick(i);

  $("btn-live-copy-proof")?.addEventListener("click", async () => {
    const payload = JSON.stringify(
      {
        chainId: 97,
        vaultAddress: liveState.vaultAddress || null,
        vaultId: liveState.vaultId || null,
        transactions: liveState.proofTxs,
      },
      null,
      2
    );
    try {
      await navigator.clipboard.writeText(payload);
      showToast("Copied session proof JSON");
    } catch {
      showToast("Copy unavailable in this browser", { isError: true });
    }
  });

  liveActions = {
    refreshLiveVaultMeta,
    refreshLiveBalances,
    unwrapCUsdc: (raw) => handleUnwrapCUsdc(raw, "live-manage-progress"),
    handleWalletConnect,
    refreshMyVaultInbox,
    renderLiveInbox,
    syncClaimModeLayout,
    pushLiveProof,
  };

  syncLiveRecipientUI();
  syncLiveGuardianUI();
  syncStep2NicknameInputs();
  syncLiveDepositLabel();
  updateLiveEditSplitSum();
  window.addEventListener("resize", () => syncAllGlidePills({ instant: true }));
}

// Init (handle ?preset=, ?contract=&vault=/vaultId=, and #testnet/#security deep links)
let pendingSharedContract = "";
let pendingSharedVaultId = "";
let liveActions = null;

sanitizeUrlWalletParams();
try {
  const params = new URLSearchParams(window.location.search);
  const presetKey = params.get("preset");
  const presetMap = { family: 0, bonus: 1, tuition: 2 };
  if (presetKey && presetMap[presetKey] !== undefined) {
    state = await createInitialState(presetMap[presetKey]);
  }
  const hash = (window.location.hash || "").replace(/^#/, "");
  if (hash === "testnet" || hash === "security") {
    activeLane = hash;
  }
  const contractParam = (params.get("contract") || "").trim();
  const vaultParam = (params.get("vault") || params.get("vaultId") || "").trim();
  if (contractParam && isValidLiveAddress(contractParam)) {
    pendingSharedContract = contractParam;
    pendingSharedVaultId = /^[1-9]\d*$/.test(vaultParam) ? vaultParam : "1";
    activeLane = "testnet";
  } else {
    const savedAddr = getSavedContractAddress();
    const sharedAddr = getCanonicalSharedContract();
    if (savedAddr) {
      liveState.vaultAddress = savedAddr;
    } else if (sharedAddr) {
      liveState.vaultAddress = sharedAddr;
    }
  }
} catch {
  // Ignore URL parsing issues
}

async function initSharedSafeFromUrl(contractAddr, vaultId) {
  try {
    const code = await rpcGetCode(contractAddr);
    if (!code || code.length <= 2) {
      try {
        const url = new URL(window.location.href);
        url.searchParams.delete("contract");
        url.searchParams.delete("vault");
        url.searchParams.delete("vaultId");
        window.history.replaceState({}, document.title, url.pathname + url.search + url.hash);
      } catch {
        // Ignore history restrictions
      }
      showToast("Ignored invalid safe link: address is not a deployed SilentWill contract.", {
        isError: true,
      });
      return;
    }
    switchLane("testnet");
    liveState.vaultAddress = contractAddr;
    liveState.profileDecryptedByKey.clear();
    saveContractAddress(contractAddr);
    liveState.claimMode = true;
    liveState.showCreatorInClaimMode = false;
    liveState.vaultId = vaultId || "1";
    if ($("custom-vault-address")) $("custom-vault-address").value = contractAddr;
    if ($("live-vault-id")) $("live-vault-id").value = liveState.vaultId;
    syncSetupCardUI();
    updateClaimProfileScanBanner();
    renderLiveInbox();
    if (liveActions?.refreshLiveVaultMeta) {
      await liveActions.refreshLiveVaultMeta(liveState.vaultId).catch((err) => {
        showToast(friendlyWalletError(err), { isError: true });
      });
    }
    if (liveState.account && liveState.chainId === BSC_TESTNET.chainIdDec) {
      refreshMyVaultInbox({ silent: true }).catch(() => {});
    }
  } catch (err) {
    showToast(friendlyWalletError(err), { isError: true });
  }
}

storyRecipientCount = Math.max(1, Math.min(4, state.draftWeightsBps.filter((w) => w > 0).length || 2));
buildDialTicks();
renderZamaContracts();
renderAll();
if (activeLane !== "story") {
  switchLane(activeLane);
}
loadProofJson();
bindEvents();
if (isValidLiveAddress(liveState.vaultAddress) && $("custom-vault-address")) {
  $("custom-vault-address").value = liveState.vaultAddress;
}
syncHeaderWalletUI();
syncSetupCardUI();
updateClaimProfileScanBanner();
renderLiveInbox();
initHoldToConfirm();
initMagneticButton();
initOriginMenu();
initLedgerSearch();
initOnboardingGuide();
if (pendingSharedContract) {
  initSharedSafeFromUrl(pendingSharedContract, pendingSharedVaultId);
}
requestAnimationFrame(() => syncAllGlidePills({ instant: true }));
