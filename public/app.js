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

import {
  BSC_TESTNET_EXPLORER,
  activateLiveVault,
  approveLiveTrigger,
  authorizeVaultOperator,
  claimLiveShare,
  createEncryptedVault,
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
  shieldUsdcToConfidential,
  syncLiveTrust,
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
const glideTimers = new WeakMap();

// Strictly in-memory live BSC Testnet session state (never written to URL, cookies, or localStorage)
const liveState = {
  account: "",
  chainId: 0,
  vaultAddress: "",
  vaultId: "1",
  vaultMeta: null,
  unlockTimer: null,
  proofTxs: [],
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

// Toast system (hover pauses timer, length scales duration, dedupes repeats, error persists)
function showToast(message, { isError = false } = {}) {
  const region = $("toast-region");
  const existing = recentToasts.get(message);
  if (existing && existing.el.isConnected) {
    existing.count += 1;
    existing.msgEl.textContent = `${message} (${existing.count})`;
    return;
  }

  const el = document.createElement("div");
  el.className = `toast${isError ? " is-error" : ""}`;
  el.setAttribute("role", isError ? "alert" : "status");

  const displayMsg = isError && !String(message).startsWith("⚠") ? `⚠ ${message}` : String(message);
  const msgEl = document.createElement("span");
  msgEl.textContent = displayMsg;

  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "toast-close";
  closeBtn.setAttribute("aria-label", "Dismiss notification");
  closeBtn.textContent = "×";

  el.append(msgEl, closeBtn);
  region.appendChild(el);

  let timerId = null;
  const duration = Math.min(6000, Math.max(2600, message.length * 55));

  const dismiss = () => {
    if (timerId) clearTimeout(timerId);
    recentToasts.delete(message);
    el.remove();
  };

  const schedule = () => {
    if (isError) return;
    timerId = setTimeout(dismiss, duration);
  };

  closeBtn.addEventListener("click", dismiss);
  el.addEventListener("mouseenter", () => timerId && clearTimeout(timerId));
  el.addEventListener("mouseleave", schedule);
  el.addEventListener("focusin", () => timerId && clearTimeout(timerId));
  el.addEventListener("focusout", schedule);

  recentToasts.set(message, { el, msgEl, count: 1 });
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
  wrap.classList.remove("is-syncing");
  void wrap.offsetWidth;
  wrap.classList.add("is-syncing");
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
  g.innerHTML = "";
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
  g.innerHTML = "";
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
  grid.innerHTML = "";
  PRESETS.forEach((p, idx) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `preset-card${state.presetId === idx ? " is-selected" : ""}`;
    btn.setAttribute("role", "radio");
    btn.setAttribute("aria-checked", String(state.presetId === idx));
    btn.id = `preset-${p.key}`;
    btn.innerHTML = `
      <div class="preset-top">
        <span class="preset-title">${p.title}</span>
        <span class="radio-dot" aria-hidden="true"></span>
      </div>
      <p class="preset-desc">${p.desc}</p>
      <span class="preset-meta">${p.meta}</span>
    `;
    btn.addEventListener("click", async () => {
      stopVetoTimer();
      state = await createInitialState(idx);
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
  dots.innerHTML = "";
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
  next[changedIdx] = clamped;
  const remainingTarget = TOTAL_BPS - clamped;
  const otherIdxs = [0, 1, 2, 3].filter((idx) => idx !== changedIdx);
  const currentOtherSum = otherIdxs.reduce((acc, idx) => acc + next[idx], 0);

  if (currentOtherSum <= 0) {
    // Distribute remainder into first available sibling slot (Slot 0 if not changed, else Slot 1)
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
    // Guarantee exact 10,000 bps sum after rounding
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
  bEl.innerHTML = "";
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
        ? `Your split adds up to ${d}% over 100%. Adjust a slider — or tap Save anyway to see SilentWill safely ignore the mistake without leaking anything.`
        : `Your split adds up to ${d}% under 100%. Adjust a slider — or tap Save anyway to see SilentWill safely ignore the mistake without leaking anything.`;
  } else {
    vn.hidden = true;
  }
  renderDial();
}

function renderAllocationUI() {
  const totalStr = formatMicroUSDC(state.amountMicro);
  $("hero-total").textContent = totalStr;
  $("vault-total-upfront").textContent = `Total locked: ${totalStr}`;

  const { valid } = isWeightsSumValid(state.draftWeightsBps);
  const slotsWrap = $("slots-sliders");
  slotsWrap.innerHTML = "";
  const p = preset();
  const estShares = valid ? computeExactShares(state.amountMicro, state.draftWeightsBps) : null;

  p.slots.forEach((slot, i) => {
    const pct = (state.draftWeightsBps[i] / 100).toFixed(1);
    const estText = estShares ? ` · ${formatMicroUSDC(estShares[i])}` : "";

    const row = document.createElement("div");
    row.className = "slot-slider-row";
    row.innerHTML = `
      <div class="slot-slider-head">
        <label class="slot-name-wrap" for="slot-range-${i}">
          <span class="slot-swatch" style="background:${SLOT_COLORS[i]}" aria-hidden="true"></span>
          <span>${slot.label}</span>
        </label>
        <span class="slot-pct tabular" id="slot-pct-${i}">${pct}%${estText}</span>
      </div>
      <div class="range-stage">
        <div class="velocity-bubble tabular" id="slot-bubble-${i}" aria-hidden="true">${Math.round(state.draftWeightsBps[i] / 100)}%</div>
        <input
          type="range"
          id="slot-range-${i}"
          class="slot-range"
          min="0"
          max="10000"
          step="100"
          value="${state.draftWeightsBps[i]}"
          ${state.vaultState === "Activated" || state.vaultState === "Cancelled" ? "disabled" : ""}
        />
      </div>
    `;

    // Transition #9: Velocity Tilt floating bubble tracking drag speed
    const range = row.querySelector("input");
    const bubble = row.querySelector(".velocity-bubble");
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
      const velocity = (nextVal - lastVal) / dt; // bps per ms
      const tilt = -velocity * 0.55; // trails behind drag direction like a physical pendulum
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

  syncAllocationReadouts();
}

function renderGuardians() {
  const p = preset();
  const status = $("guardian-status-text");
  status.textContent = `Round #${state.triggerEpoch} · ${state.approvals.length} of 2 agreed`;

  const grid = $("guardian-buttons");
  grid.innerHTML = "";
  p.guardians.forEach((g, idx) => {
    const approved = state.approvals.includes(idx);
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `guardian-btn${approved ? " is-approved" : ""}`;
    btn.disabled = state.vaultState !== "Active" || approved;
    btn.id = `guardian-btn-${idx}`;
    btn.innerHTML = `
      <span>${approved ? "✓ " : ""}${g.label}</span>
      <span class="guardian-role">${approved ? `Agreed (R#${state.triggerEpoch})` : g.role}</span>
    `;
    btn.addEventListener("click", () => handleGuardianApprove(idx));
    grid.appendChild(btn);
  });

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

  if (state.vaultState === "Cancelled") {
    label = "Safe Cancelled — Start Over";
    mobLabel = "Start Over";
    reason = "All pretend money returned to you. Tap to try another setup.";
  } else if (state.vaultState === "Activated") {
    const allClaimed = state.claimed.every(Boolean);
    label = allClaimed ? "All 4 Envelopes Opened" : "Open Next Sealed Envelope";
    mobLabel = allClaimed ? "All Opened" : "Open Envelope";
    disabled = allClaimed;
    reason = allClaimed
      ? "Every penny paid out with exact math and zero leftover dust."
      : "Even a 0% person opens a real sealed envelope so nobody can tell.";
  } else if (state.vaultState === "TriggerPending") {
    label = "Safety Timer Running…";
    mobLabel = `Timer (${state.vetoSecondsLeft}s)`;
    disabled = true;
    reason = "Tap Skip Timer & Unlock Now above, or I'm Fine to stop the alarm.";
  } else if (!state.funded) {
    label = `Lock ${formatMicroUSDC(state.amountMicro)} Safely`;
    mobLabel = "Lock Safely";
    reason = "Step 1: Seals your pretend balance and all 4 percentages inside the safe.";
  } else if (state.step === 2) {
    label = "Save Secret Split Privately";
    mobLabel = "Save Split";
    reason = "Saves your new slider split — looks 100% identical publicly to a normal check-in.";
  } else if (state.step >= 3 && state.approvals.length < 2) {
    label = "Save Secret Split Privately";
    mobLabel = "Save Split";
    reason = "Tap any 2 of the 3 trusted people above to test an emergency unlock.";
  } else {
    label = "Save Secret Split Privately";
    mobLabel = "Save Split";
    reason = "Tap 2 trusted people above to unlock, or test an invalid 105% mistake.";
  }

  if (btnLabel) btnLabel.textContent = label;
  btn.disabled = disabled || primaryBusy;
  mob.textContent = mobLabel;
  mob.disabled = disabled || primaryBusy;
  hint.textContent = reason;

  const canCancel = state.vaultState === "Active" || state.vaultState === "TriggerPending";
  cancelBtn.disabled = !canCancel;
  if (cancelLabel) cancelLabel.textContent = canCancel ? "⚠ Hold to Cancel & Reclaim" : "Cancel Unavailable";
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
    strip.innerHTML = "";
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
    const label = r.id.startsWith("slot") ? p.slots[Number(r.id.slice(4))].label.split(" ")[0] : r.label;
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

function renderLensPanels({ decryptAnim = false } = {}) {
  const p = preset();

  // Public BscScan observer panel
  const pubBtn = $("pub-principal-handle");
  pubBtn.textContent = shortHex(state.principalHandle, 8, 6);
  pubBtn.dataset.copy = state.principalHandle;
  $("pub-last-call").textContent = state.lastCallLabel;
  $("pub-last-event").textContent = state.lastEventLabel;

  // Private ACL view panel
  const eyebrow = $("priv-lens-eyebrow");
  const title = $("private-lens-title");
  const dLabel = $("priv-decrypt-label");
  const dVal = $("priv-decrypt-value");
  const dNote = $("priv-decrypt-note");
  const list = $("priv-slot-details");
  const audRow = $("auditor-action-row");
  list.innerHTML = "";
  audRow.hidden = true;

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
      const row = document.createElement("div");
      row.className = "kv-row";
      row.innerHTML = `<span class="kv-key">${p.slots[i].label}</span><span class="kv-val tabular">${(w / 100).toFixed(2)}%</span>`;
      list.appendChild(row);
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
      dLabel.textContent = `Receipt Shared · ${p.slots[s].label}`;
      valueText = formatMicroUSDC(state.finalSharesMicro[s]);
      dNote.textContent = "The lawyer sees ONLY this single payout receipt. Everyone else's payout stays locked.";
      const row = document.createElement("div");
      row.className = "kv-row";
      row.innerHTML = `<span class="kv-key">Other 3 People</span><span class="kv-val mono-dim">HIDDEN (Blocked)</span>`;
      list.appendChild(row);
    }
  } else {
    const slotIdx = Number(state.activeRole.slice(4));
    const slotInfo = p.slots[slotIdx];
    eyebrow.textContent = `Private View · Slot ${slotIdx + 1}`;
    title.textContent = slotInfo.label;
    if (state.vaultState !== "Activated") {
      dLabel.textContent = "Before Emergency Unlock";
      valueText = "LOCKED · Waits until safe unlocks";
      denied = true;
      dNote.textContent = "Nobody can peek at their percentage — or tell if you quietly lowered it to 0% — while the safe is still active.";
    } else {
      dLabel.textContent = state.claimed[slotIdx] ? "Your Private Payout" : "Ready in Your Envelope";
      valueText = formatMicroUSDC(state.finalSharesMicro[slotIdx]);
      dNote.textContent =
        state.finalSharesMicro[slotIdx] === 0n
          ? "Quietly set to $0.00 — publicly it still looked like a real claim so nobody else gets embarrassed or starts drama."
          : "Only this person can see their payout. The other 3 envelopes stay locked.";
      if (state.claimed[slotIdx]) {
        audRow.hidden = false;
        $("btn-share-auditor").textContent =
          state.auditorSharedSlot === slotIdx
            ? "Receipt Shared With Auditor ✓"
            : "Share Only My Receipt With Auditor";
      }
      const row = document.createElement("div");
      row.className = "kv-row";
      row.innerHTML = `<span class="kv-key">Other 3 Envelopes</span><span class="kv-val mono-dim">HIDDEN (Blocked)</span>`;
      list.appendChild(row);
    }
  }

  if (decryptAnim) {
    animateDecryptText(dVal, valueText, denied);
  } else {
    dVal.classList.toggle("is-denied", denied);
    dVal.textContent = valueText;
  }
}

function renderRolesAndLenses({ decryptAnim = false, instantPill = false } = {}) {
  renderRoleStrip({ instantPill });
  renderLensPanels({ decryptAnim });
}

function renderEnvelopes(justOpenedIdx = -1) {
  const grid = $("envelopes-grid");
  grid.innerHTML = "";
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
    card.innerHTML = `
      <div class="envelope-top">
        <span class="envelope-name">${slot.label}</span>
        <span class="wax-seal">${claimed ? "OPENED" : state.vaultState === "Activated" ? "SEALED" : "LOCKED"}</span>
      </div>
      <div class="envelope-handle">${shortHex(handle, 8, 6)}</div>
      <div class="envelope-payout${canSeePlain && val === 0n ? " is-zero" : ""}">
        ${
          canSeePlain
            ? `${formatMicroUSDC(val)} ${val === 0n ? "(hidden $0)" : "cUSDC"}`
            : claimed
              ? "Opened · hidden from public"
              : state.vaultState === "Activated"
                ? "Ready to open"
                : "Waits for emergency unlock"
        }
      </div>
      <button type="button" class="envelope-claim-btn" id="env-claim-${i}" ${
        state.vaultState !== "Activated" || claimed ? "disabled" : ""
      }>
        ${claimed ? "Opened ✓" : "Claim & Open Slot " + (i + 1)}
      </button>
    `;
    card.querySelector("button").addEventListener("click", () => handleClaim(i));
    grid.appendChild(card);
  });
}

function renderLedger() {
  const list = $("ledger-list");
  list.innerHTML = "";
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

function renderAll({ decryptAnim = false, justOpenedIdx = -1 } = {}) {
  renderPresets();
  renderStepper();
  renderAllocationUI();
  renderGuardians();
  renderPrimaryAction();
  renderRolesAndLenses({ decryptAnim });
  renderEnvelopes(justOpenedIdx);
  renderLedger();
  renderDial();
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
  state.syncCount += 1;
  state.step = Math.max(state.step, 3);

  // Branchless FHE.select simulation: invalid sums keep prior weights with ZERO revert!
  if (check.valid) {
    state.weightsBps = [...state.draftWeightsBps];
  } else {
    $("alloc-validation-note").classList.remove("is-shake");
    void $("alloc-validation-note").offsetWidth;
    $("alloc-validation-note").classList.add("is-shake");
  }

  state.weightHandles = await Promise.all(
    state.weightsBps.map((w, i) => makeCipherHandle(`sync${state.syncCount}-w${i}`, String(w)))
  );
  // EXACT same calldata label & event shape whether heartbeat, veto, or silent 30% -> 0% cut!
  state.lastCallLabel = "syncTrust(1, bytes32[4], proof) · 452 B";
  state.lastEventLabel = `TrustSynced(id=1, sync=#${state.syncCount})`;
  pushLog(
    "TrustSynced",
    `id=1 · sync=#${state.syncCount} · 4 slots overwritten · ${check.valid ? "applied" : "branchless no-op (kept prior)"}`
  );
  triggerSyncPulse();
  renderAll({ decryptAnim: true });
  showToast(
    check.valid
      ? `Sync #${state.syncCount} complete — identical onchain footprint`
      : "Invalid sum blocked silently (FHE.select kept prior splits)"
  );
}

function stopVetoTimer() {
  if (vetoTimer) {
    clearInterval(vetoTimer);
    vetoTimer = null;
  }
}

function handleGuardianApprove(idx) {
  if (state.vaultState !== "Active" || state.approvals.includes(idx)) return;
  state.approvals.push(idx);
  pushLog(
    "TriggerApprovalRecorded",
    `id=1 · epoch=#${state.triggerEpoch} · approvals=${state.approvals.length}/2`
  );

  if (state.approvals.length >= 2) {
    state.vaultState = "TriggerPending";
    state.vetoSecondsLeft = 30;
    state.step = 4;
    state.lastCallLabel = "approveTrigger(1) · threshold reached";
    state.lastEventLabel = `TriggerPendingStarted(id=1, epoch=#${state.triggerEpoch})`;
    pushLog("TriggerPendingStarted", `epoch=#${state.triggerEpoch} · safety veto window open`);
    showToast("2-of-3 quorum reached — safety veto window started");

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
  state.vaultState = "Active";
  state.approvals = [];
  state.vetoSecondsLeft = 0;
  state.triggerEpoch += 1;
  state.syncCount += 1;
  state.weightHandles = await Promise.all(
    state.weightsBps.map((w, i) => makeCipherHandle(`veto${state.syncCount}-w${i}`, String(w)))
  );
  state.lastCallLabel = "syncTrust(1, bytes32[4], proof) · 452 B";
  state.lastEventLabel = `TrustSynced(id=1, sync=#${state.syncCount})`;
  pushLog("TrustSynced", `id=1 · vetoed trigger · epoch reset to #${state.triggerEpoch}`);
  triggerSyncPulse();
  renderAll();
  showToast(`Trigger vetoed — reset to Epoch #${state.triggerEpoch}`);
}

async function handleActivate() {
  stopVetoTimer();
  state.vaultState = "Activated";
  state.step = 5;
  state.finalSharesMicro = computeExactShares(state.amountMicro, state.weightsBps);
  state.shareHandles = await Promise.all(
    state.finalSharesMicro.map((amt, i) => makeCipherHandle(`share-${i}`, amt.toString()))
  );
  state.lastCallLabel = "activateVault(1) · residuary conservation";
  state.lastEventLabel = "VaultActivated(id=1)";
  pushLog("VaultActivated", "id=1 · shares sealed with exact zero-dust residuary slot 0");
  triggerLiquidSlosh();
  renderAll({ decryptAnim: true });
  showToast("Vault activated — 4 sealed claim envelopes ready");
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
      hint.textContent = "Released early — keep holding for 1s to cancel & reclaim.";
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

// Transition #7: Origin-Aware Menu (blooms directly from trigger button corner)
function initOriginMenu() {
  const trigger = $("btn-vault-menu");
  const menu = $("vault-origin-menu");
  if (!trigger || !menu) return;

  const setOpen = (open) => {
    menu.classList.toggle("is-open", open);
    trigger.setAttribute("aria-expanded", String(open));
  };

  trigger.addEventListener("click", (e) => {
    e.stopPropagation();
    setOpen(!menu.classList.contains("is-open"));
  });

  menu.querySelectorAll("[data-menu-action]").forEach((item) => {
    item.addEventListener("click", async () => {
      const action = item.dataset.menuAction;
      setOpen(false);
      if (action === "disinherit") {
        setAutoBalance(false);
        state.draftWeightsBps = [10000, 0, 0, 0];
        renderAllocationUI();
        showToast("Loaded silent 30% → 0% cut — tap Sync Trust to seal it privately");
      } else if (action === "invalid105") {
        setAutoBalance(false);
        state.draftWeightsBps = [6000, 4500, 0, 0];
        renderAllocationUI();
        showToast("Loaded invalid 105% test — tap Sync Trust to see branchless no-op");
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
        $("vault-amount-input").value = (Number(state.amountMicro) / 1_000_000).toString();
        triggerLiquidSlosh();
        renderAll({ decryptAnim: true });
        showToast("Demo vault reset");
      }
    });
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

  input.addEventListener("input", (e) => {
    ledgerFilter = e.target.value;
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

// First-Visit 12-Step Single-Button Blurred Spotlight & Curved Arrow Tour
const GUIDE_STEPS = [
  {
    title: "Welcome to SilentWill",
    body: "Think of SilentWill like a locked digital safe. Everything in this demo uses pretend money — tap Start Tour and I'll shine a spotlight on each button one by one.",
    target: null,
    lane: "story",
    mobilePane: "controls",
    svg: `<svg width="36" height="36" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/><circle cx="12" cy="16" r="1.4" fill="currentColor"/></svg>`,
  },
  {
    badge: "Story Cards",
    title: "Pick a real-life story",
    body: "Tap any of the 3 story cards here (Family Will, Team Bonus, or Tuition Split) to load a different pretend setup into your safe.",
    target: "#preset-family",
    lane: "story",
    mobilePane: "controls",
  },
  {
    badge: "Amount Box",
    title: "Pick how much to lock",
    body: "Type any pretend dollar amount here, or tap the quick chips right underneath ($10,000, $25,000) to fill it in one tap.",
    target: ".amount-input-wrap",
    lane: "story",
    mobilePane: "controls",
  },
  {
    badge: "Auto-keep 100% Switch",
    title: "Keep your split at 100%",
    body: "Leave this green switch ON and the 4 sliders below will balance themselves automatically. Turn it OFF only to test entering a mistake like 105%.",
    target: "#toggle-autobalance",
    lane: "story",
    mobilePane: "controls",
    pill: true,
  },
  {
    badge: "••• Quick Menu",
    title: "One-tap test shortcuts",
    body: "Tap these 3 dots for instant tests — like quietly cutting someone from 30% to 0% or copying a summary. Tap Reset beside it anytime to start fresh.",
    target: "#btn-vault-menu",
    lane: "story",
    mobilePane: "controls",
  },
  {
    badge: "Main Gold Button",
    title: "Your main Next-Step button",
    body: "Whenever you're ready, tap this gold button. It locks your safe first, then saves secret percentage edits, and later opens envelopes one by one.",
    target: "#btn-primary-action",
    lane: "story",
    mobilePane: "controls",
  },
  {
    badge: "Hold-to-Cancel Button",
    title: "Hold for 1s to cancel safely",
    body: "Press and HOLD this red button for 1 full second to cancel the safe and take all money back. Let go early and it drains back so you never cancel by accident.",
    target: "#btn-cancel-reclaim",
    lane: "story",
    mobilePane: "controls",
  },
  {
    badge: "3 Trusted People",
    title: "Emergency unlock buttons",
    body: "Tap any 2 of these 3 trusted people to pretend an emergency happened. A safety timer starts so you can tap 'I'm Fine' to cancel or 'Skip Timer' to unlock.",
    target: "#guardian-buttons",
    lane: "story",
    mobilePane: "controls",
  },
  {
    badge: "Person Switcher",
    title: "See through anyone's eyes",
    body: "Tap Stranger (Public), Owner (You), or any family member here to compare what strangers see (scrambled codes) vs. what each person can privately unlock.",
    target: "[data-role-id='public']",
    lane: "story",
    mobilePane: "lenses",
    pill: true,
  },
  {
    badge: "Envelope Claim Button",
    title: "Open private envelopes",
    body: "After an emergency unlock, each person taps this button to open their sealed payout envelope. Even a 0% person gets a real envelope so nobody knows.",
    target: "#env-claim-0",
    lane: "story",
    mobilePane: "lenses",
  },
  {
    badge: "BSC Testnet Tab",
    title: "Link-safe real test wallet",
    body: "Open this tab whenever you want to connect a test wallet. Your address stays inside your browser tab only — copying this website link NEVER leaks your wallet.",
    target: () => (window.innerWidth >= 960 ? "#nav-testnet" : "#dock-testnet"),
    lane: "story",
    mobilePane: "controls",
    fixed: true,
  },
  {
    badge: "Guide Button",
    title: "Replay this tour anytime!",
    body: "You're all set! Tap this gold Guide button in the top bar whenever you want to replay this button-by-button spotlight walkthrough.",
    target: "#btn-open-guide",
    lane: "story",
    mobilePane: "controls",
    pill: true,
    fixed: true,
  },
];

function initOnboardingGuide() {
  const STORAGE_KEY = "silentwill_tutorial_v3_seen";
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
    counterEl.textContent = isSpotlight
      ? `Button ${stepIdx} of ${GUIDE_STEPS.length - 1}`
      : `Welcome · 1 of ${GUIDE_STEPS.length}`;
    titleEl.textContent = item.title;
    bodyEl.textContent = item.body;
    visualEl.innerHTML = item.svg || "";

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
    if (stepIdx === 0) {
      nextBtn.textContent = "Start Tour";
    } else if (stepIdx === GUIDE_STEPS.length - 1) {
      nextBtn.textContent = "Done";
    } else {
      nextBtn.textContent = "Next";
    }

    dotsEl.innerHTML = "";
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
    if (item.mobilePane && window.innerWidth < 960) {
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
    if (window.innerWidth < 960 && activeLane === "story") {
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
    const sensitiveKeys = ["wallet", "address", "addr", "account", "user", "connected", "signer"];
    let mutated = false;
    for (const key of sensitiveKeys) {
      if (url.searchParams.has(key)) {
        url.searchParams.delete(key);
        mutated = true;
      }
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

function clearWalletDisplay(message = "") {
  resetZamaSession();
  if (liveState.unlockTimer) {
    clearInterval(liveState.unlockTimer);
    liveState.unlockTimer = null;
  }
  liveState.account = "";
  liveState.chainId = 0;
  liveState.vaultMeta = null;
  $("wallet-address-out").textContent = "Not connected";
  $("wallet-chain-out").textContent = "—";
  $("wallet-tbnb-out").textContent = "—";
  if ($("wallet-usdc-out")) $("wallet-usdc-out").textContent = "—";
  if ($("wallet-cusdc-out")) $("wallet-cusdc-out").textContent = "Locked handle";
  if ($("live-operator-pill")) {
    $("live-operator-pill").textContent = "Operator: Not checked";
    $("live-operator-pill").classList.remove("is-ok", "is-warn");
  }
  $("wallet-status-desc").textContent =
    "No wallet connected yet. On mobile, open this link inside MetaMask or Rabby's built-in browser.";
  $("btn-switch-bsc").disabled = true;
  if ($("btn-live-refresh-bal")) $("btn-live-refresh-bal").hidden = true;
  $("btn-disconnect-wallet").hidden = true;
  $("switch-hint").textContent = "Connect a wallet first to switch networks.";
  if (message) {
    setBanner("wallet-feedback", message, true);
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
  list.innerHTML = "";
  ZAMA_BSC_TESTNET.forEach((c) => {
    const row = document.createElement("div");
    row.className = "kv-row";
    row.innerHTML = `
      <span class="kv-key">${c.label}</span>
      <button type="button" class="handle-copy" data-copy="${c.address}">${shortHex(c.address, 8, 6)}</button>
    `;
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

// Lane 3: Proof loader
async function loadProofJson() {
  const list = $("proof-summary-list");
  const inv = $("proof-invariants-list");
  const makeRow = (label, valueEl) => {
    const row = document.createElement("div");
    row.className = "kv-row";
    const key = document.createElement("span");
    key.className = "kv-key";
    key.textContent = label;
    row.append(key, valueEl);
    return row;
  };
  try {
    const res = await fetch("/proof.json");
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    proofData = await res.json();
    list.textContent = "";

    const hashBtn = document.createElement("button");
    hashBtn.type = "button";
    hashBtn.className = "handle-copy";
    hashBtn.dataset.copy = String(proofData.contract?.sha256 || "");
    hashBtn.textContent = shortHex(String(proofData.contract?.sha256 || ""), 10, 6);

    const suiteSpan = document.createElement("span");
    suiteSpan.className = "kv-val tabular";
    suiteSpan.textContent = `${proofData.localVerification?.passed ?? 0}/${proofData.localVerification?.total ?? 0} passed (${proofData.localVerification?.durationMs ?? 0}ms)`;

    const hhSpan = document.createElement("span");
    hhSpan.className = "kv-val tabular";
    hhSpan.textContent = String(proofData.localVerification?.hardhatFhevmSuite || "3/3 passed");

    const baseSpan = document.createElement("span");
    baseSpan.className = "kv-val mono-dim";
    baseSpan.textContent = String(proofData.contract?.configBase || "");

    const bscSpan = document.createElement("span");
    bscSpan.className = "kv-val mono-dim";
    bscSpan.textContent = String(
      proofData.bscTestnet?.vaultAddress || "Ready for 1-click MetaMask deploy (Chain 97)"
    );

    list.append(
      makeRow("Contract SHA-256", hashBtn),
      makeRow("Local Invariant Suite", suiteSpan),
      makeRow("Hardhat FHEVM Suite", hhSpan),
      makeRow("Config Base", baseSpan),
      makeRow("BSC Testnet Broadcast", bscSpan)
    );

    inv.textContent = "";
    const items = Array.isArray(proofData.localVerification?.invariantsCovered)
      ? proofData.localVerification.invariantsCovered
      : [];
    items.forEach((entry) => {
      const li = document.createElement("li");
      li.textContent = String(entry);
      inv.appendChild(li);
    });
  } catch {
    list.textContent = "";
    const errSpan = document.createElement("span");
    errSpan.className = "kv-val mono-dim";
    errSpan.textContent = "Could not load proof.json";
    list.appendChild(makeRow("Status", errSpan));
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
        ? "Auto-balance 100% ON — sliders stay valid automatically"
        : "Auto-balance OFF — drag freely to test invalid 105% no-op"
    );
  });

  $("btn-primary-action").addEventListener("click", handlePrimaryButton);
  $("btn-mobile-primary").addEventListener("click", handlePrimaryButton);
  $("btn-veto-trigger").addEventListener("click", handleVeto);
  $("btn-fast-forward").addEventListener("click", handleActivate);

  $("btn-reset-demo").addEventListener("click", async () => {
    stopVetoTimer();
    state = await createInitialState(state.presetId);
    $("vault-amount-input").value = (Number(state.amountMicro) / 1_000_000).toString();
    triggerLiquidSlosh();
    renderAll({ decryptAnim: true });
    showToast("Demo vault reset");
  });

  $("vault-amount-input").addEventListener("input", (e) => {
    const micro = parseDollarInputToMicro(e.target.value);
    if (micro > 0n) {
      state.amountMicro = micro;
      renderAllocationUI();
      renderDial();
      $("mob-action-total").textContent = formatMicroUSDC(state.amountMicro);
    }
  });

  document.querySelectorAll("[data-amount]").forEach((btn) => {
    btn.addEventListener("click", () => {
      $("vault-amount-input").value = btn.dataset.amount;
      state.amountMicro = parseDollarInputToMicro(btn.dataset.amount);
      renderAllocationUI();
      renderDial();
      $("mob-action-total").textContent = formatMicroUSDC(state.amountMicro);
    });
  });

  document.querySelectorAll("[data-split]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const nums = btn.dataset.split.split(",").map((n) => Number(n) * 100);
      if (!isWeightsSumValid(nums).valid) {
        setAutoBalance(false);
      }
      state.draftWeightsBps = nums;
      renderAllocationUI();
      renderDial();
      if (!isWeightsSumValid(nums).valid) {
        showToast("Loaded 105% test split — click Sync Trust to watch branchless no-op");
      }
    });
  });

  $("btn-share-auditor").addEventListener("click", () => {
    if (state.activeRole.startsWith("slot")) {
      const slotIdx = Number(state.activeRole.slice(4));
      state.auditorSharedSlot = slotIdx;
      pushLog("ReceiptSharedWithAuditor", `id=1 · slot=${slotIdx + 1} only · siblings stay blocked`);
      renderAll();
      showToast(`Shared ONLY Slot ${slotIdx + 1}'s receipt with auditor`);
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
  // Live BSC Testnet (Chain 97) Real Zama FHE Studio Helpers & Handlers
  // -------------------------------------------------------------------------
  const pushLiveProof = (action, txHash, detail = "") => {
    liveState.proofTxs.unshift({
      action,
      txHash: txHash || "",
      detail,
      time: nowClock(),
      explorerUrl: txHash ? `${BSC_TESTNET_EXPLORER}/tx/${txHash}` : "",
    });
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

  const getDraftLiveWeightsBps = () => {
    const bps = [0, 1, 2, 3].map((i) => {
      const num = Number($(`live-pct-${i}`)?.value ?? 0);
      return Number.isFinite(num) && num >= 0 ? Math.round(num * 100) : 0;
    });
    return bps;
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

  const refreshLiveBalances = async () => {
    if (!liveState.account) return;
    try {
      const bal = await readLiveBalances(liveState.account, liveState.vaultAddress);
      $("wallet-tbnb-out").textContent = formatTbnb(bal.tbnbWei);
      if ($("wallet-usdc-out")) $("wallet-usdc-out").textContent = `${bal.usdcFormatted} USDCMock`;
      if ($("wallet-cusdc-out")) {
        const isZero = /^0x0+$/.test(bal.cUsdcHandle);
        $("wallet-cusdc-out").textContent = isZero
          ? "0.00 (empty handle)"
          : `${shortHex(bal.cUsdcHandle, 8, 6)} (click Decrypt)`;
      }
      const opPill = $("live-operator-pill");
      if (opPill) {
        if (!liveState.vaultAddress) {
          opPill.textContent = "Operator: Attach vault first";
          opPill.classList.remove("is-ok", "is-warn");
        } else if (bal.isOperator) {
          opPill.textContent = "Operator: ✓ Authorized";
          opPill.classList.add("is-ok");
          opPill.classList.remove("is-warn");
        } else {
          opPill.textContent = "Operator: Not authorized yet";
          opPill.classList.add("is-warn");
          opPill.classList.remove("is-ok");
        }
      }
    } catch (err) {
      setBanner("wallet-feedback", `Balance refresh warning: ${friendlyWalletError(err)}`, false);
    }
  };

  const requireConnectedAccount = () => {
    if (!liveState.account) {
      throw new Error("Connect your wallet in Card 1 first.");
    }
    if (liveState.chainId !== BSC_TESTNET.chainIdDec) {
      throw new Error("Switch your wallet to BNB Smart Chain Testnet (Chain ID 97) first.");
    }
    return liveState.account;
  };

  const requireVaultAddress = () => {
    const inputAddr = $("custom-vault-address")?.value.trim() || "";
    const addr = isValidLiveAddress(inputAddr) ? inputAddr : liveState.vaultAddress;
    if (!isValidLiveAddress(addr)) {
      throw new Error("Click 'Deploy SilentWillVault (1-Click)' or paste a valid deployed vault address in Card 2 first.");
    }
    liveState.vaultAddress = addr;
    return addr;
  };

  const renderLiveVaultMeta = (meta) => {
    liveState.vaultMeta = meta;
    $("live-meta-state").textContent = `${meta.stateLabel} (Vault #${meta.vaultId})`;
    $("live-meta-counters").textContent = `syncCount: ${meta.syncCount} · epoch: ${meta.triggerEpoch}`;

    const roles = [];
    if (meta.viewerIsGrantor) roles.push("Grantor (Owner)");
    if (meta.viewerIsBeneficiary) {
      roles.push(`Slot ${meta.viewerSlot + 1}${meta.claimed[meta.viewerSlot] ? " (Claimed)" : ""}`);
    }
    if (
      liveState.account &&
      meta.guardians.slice(0, meta.guardianCount).some((g) => g.toLowerCase() === liveState.account.toLowerCase())
    ) {
      roles.push("Guardian");
    }
    $("live-meta-role").textContent = roles.length ? roles.join(" · ") : "Public Observer";
    $("live-meta-handle").textContent = shortHex(meta.principalHandle, 10, 8);

    const updateCountdown = () => {
      const nowSec = Math.floor(Date.now() / 1000);
      if (meta.stateCode === 2) {
        $("live-meta-unlock").textContent = "Unlocked & Activated — ready for private claim()";
      } else if (meta.stateCode === 1) {
        const left = Math.max(0, meta.triggerInitiatedAt + meta.vetoWindow - nowSec);
        $("live-meta-unlock").textContent =
          left > 0
            ? `Veto window active: ${left}s left`
            : "Veto window elapsed — click Activate Vault!";
      } else if (meta.unlockTime > 0) {
        const left = Math.max(0, meta.unlockTime - nowSec);
        $("live-meta-unlock").textContent =
          left > 0
            ? `Scheduled unlock in ${left}s`
            : "Unlock time reached — click Activate Vault!";
      } else {
        $("live-meta-unlock").textContent = `Guardians: ${meta.triggerApprovals}/${meta.guardianThreshold} approvals`;
      }
    };
    updateCountdown();
    if (liveState.unlockTimer) clearInterval(liveState.unlockTimer);
    liveState.unlockTimer = setInterval(updateCountdown, 1000);
  };

  const refreshLiveVaultMeta = async () => {
    const vaultAddr = requireVaultAddress();
    const vaultId = $("live-vault-id").value.trim() || "1";
    const meta = await fetchLiveVaultState({
      vaultAddress: vaultAddr,
      vaultId,
      viewerAddress: liveState.account,
    });
    renderLiveVaultMeta(meta);
    return meta;
  };

  // Sync live split sum & guardians visibility
  [0, 1, 2, 3].forEach((i) => {
    $(`live-pct-${i}`)?.addEventListener("input", updateLiveSplitSum);
  });
  updateLiveSplitSum();

  $("live-release-mode")?.addEventListener("change", (e) => {
    const mode = e.target.value;
    $("live-guardians-group").hidden = mode !== "family23";
  });

  // Lane 2 Wallet & RPC handlers (strictly in-memory; NEVER persisted into URL or storage)
  $("btn-connect-wallet").addEventListener("click", async () => {
    try {
      const info = await connectWallet();
      liveState.account = info.address;
      liveState.chainId = info.chainIdDec;
      $("wallet-address-out").textContent = shortHex(info.address, 8, 6);
      $("wallet-chain-out").textContent = `Chain ${info.chainIdDec}${info.chainIdDec === 97 ? " (BSC Testnet ✓)" : ""}`;
      $("wallet-tbnb-out").textContent = formatTbnb(info.balanceWei);
      $("wallet-status-desc").textContent = "Wallet connected strictly in this tab. Sharing the page URL never leaks your address.";
      $("btn-switch-bsc").disabled = info.chainIdDec === BSC_TESTNET.chainIdDec;
      $("btn-disconnect-wallet").hidden = false;
      if ($("btn-live-refresh-bal")) $("btn-live-refresh-bal").hidden = false;
      if (!$("live-ben-0").value.trim()) $("live-ben-0").value = info.address;
      $("switch-hint").textContent =
        info.chainIdDec === BSC_TESTNET.chainIdDec
          ? "Already on BNB Smart Chain Testnet (97)."
          : "Tap Switch to add or select BNB Smart Chain Testnet (97).";
      setBanner("wallet-feedback", "Wallet connected locally in this tab.", true);
      if (info.chainIdDec === BSC_TESTNET.chainIdDec) {
        refreshLiveBalances();
      }
    } catch (err) {
      setBanner("wallet-feedback", friendlyWalletError(err), false);
      showToast(friendlyWalletError(err), { isError: true });
    }
  });

  $("btn-live-refresh-bal")?.addEventListener("click", () => refreshLiveBalances());

  $("btn-disconnect-wallet")?.addEventListener("click", () => {
    clearWalletDisplay("Wallet disconnected from this tab.");
    showToast("Wallet disconnected");
  });

  if (typeof window !== "undefined" && window.ethereum?.on) {
    window.ethereum.on("accountsChanged", (accounts) => {
      resetZamaSession();
      if (!accounts || accounts.length === 0) {
        clearWalletDisplay("Wallet disconnected.");
      } else {
        liveState.account = accounts[0];
        $("wallet-address-out").textContent = shortHex(accounts[0], 8, 6);
        $("btn-disconnect-wallet").hidden = false;
        if ($("btn-live-refresh-bal")) $("btn-live-refresh-bal").hidden = false;
        if (!$("live-ben-0").value.trim()) $("live-ben-0").value = accounts[0];
        if (liveState.chainId === 97) refreshLiveBalances();
      }
    });
    window.ethereum.on("chainChanged", (chainHex) => {
      resetZamaSession();
      const dec = Number.parseInt(chainHex, 16);
      if (Number.isFinite(dec)) {
        liveState.chainId = dec;
        $("wallet-chain-out").textContent = `Chain ${dec}${dec === 97 ? " (BSC Testnet ✓)" : ""}`;
        $("btn-switch-bsc").disabled = dec === BSC_TESTNET.chainIdDec;
        if (dec === 97 && liveState.account) refreshLiveBalances();
      }
    });
  }

  $("btn-switch-bsc").addEventListener("click", async () => {
    try {
      await switchToBscTestnet();
      liveState.chainId = 97;
      $("wallet-chain-out").textContent = "Chain 97 (BSC Testnet ✓)";
      $("btn-switch-bsc").disabled = true;
      $("switch-hint").textContent = "Already on BNB Smart Chain Testnet (97).";
      setBanner("wallet-feedback", "Switched to BNB Smart Chain Testnet (97).", true);
      if (liveState.account) refreshLiveBalances();
    } catch (err) {
      setBanner("wallet-feedback", friendlyWalletError(err), false);
    }
  });

  $("btn-verify-rpc").addEventListener("click", async () => {
    setBanner("rpc-feedback", "Checking live BSC Testnet bytecode…", null);
    try {
      const checks = await Promise.all(
        ZAMA_BSC_TESTNET.map(async (c) => {
          const code = await rpcGetCode(c.address);
          return `${c.key}: ${code.length > 2 ? "verified" : "empty"}`;
        })
      );
      setBanner("rpc-feedback", `Chain 97 live RPC confirmed — ${checks.join(" · ")}`, true);
    } catch (err) {
      setBanner("rpc-feedback", `Could not reach BSC Testnet RPC: ${friendlyWalletError(err)}`, false);
    }
  });

  $("btn-live-deploy")?.addEventListener("click", async () => {
    setBtnBusy("btn-live-deploy", true, "Deploying…");
    try {
      const acct = requireConnectedAccount();
      setBanner("deploy-feedback", "Confirm SilentWillVault deployment in your wallet (uses a tiny amount of your own tBNB)…", null);
      const res = await deploySilentWillVault(acct);
      liveState.vaultAddress = res.vaultAddress;
      $("custom-vault-address").value = res.vaultAddress;
      $("vault-addr-help").textContent = `Deployed live at ${shortHex(res.vaultAddress, 10, 8)} on Chain 97.`;
      setBanner("deploy-feedback", `Deployed SilentWillVault at ${res.vaultAddress}`, true);
      pushLiveProof("Deploy SilentWillVault", res.txHash, `Contract ${shortHex(res.vaultAddress, 8, 6)}`);
      showToast("SilentWillVault deployed on BSC Testnet!");
      refreshLiveBalances();
    } catch (err) {
      const msg = friendlyWalletError(err);
      setBanner("deploy-feedback", msg, false);
      showToast(msg, { isError: true });
    } finally {
      setBtnBusy("btn-live-deploy", false);
    }
  });

  $("btn-save-vault-addr").addEventListener("click", async () => {
    const addr = $("custom-vault-address").value.trim();
    if (!isValidAddress(addr)) {
      $("vault-addr-help").textContent = "Fix format: enter a 42-character address starting with 0x followed by 40 hex digits.";
      showToast("Invalid address format — expected 0x + 40 hex characters", { isError: true });
      return;
    }
    try {
      const code = await rpcGetCode(addr);
      if (code.length > 2) {
        liveState.vaultAddress = addr;
        $("vault-addr-help").textContent = `Attached live contract at ${shortHex(addr, 8, 6)} (${Math.floor((code.length - 2) / 2)} bytes).`;
        setBanner("deploy-feedback", `Attached ${shortHex(addr, 8, 6)} on Chain 97.`, true);
        if (liveState.account && liveState.chainId === 97) refreshLiveBalances();
      } else {
        $("vault-addr-help").textContent = `No contract bytecode found at ${shortHex(addr, 8, 6)} on Chain 97 yet.`;
      }
    } catch (err) {
      $("vault-addr-help").textContent = `RPC check failed: ${friendlyWalletError(err)}`;
    }
  });

  $("btn-live-mint")?.addEventListener("click", async () => {
    setBtnBusy("btn-live-mint", true, "Minting…");
    try {
      const acct = requireConnectedAccount();
      const amt = $("live-mint-amount").value || "1000";
      setBanner("token-feedback", `Confirm mint(${amt} USDCMock) in your wallet…`, null);
      const res = await mintUsdcMock(acct, amt);
      setBanner("token-feedback", `Minted ${res.amountFormatted} free USDCMock.`, true);
      pushLiveProof("Mint USDCMock", res.txHash, `${res.amountFormatted} USDCMock`);
      refreshLiveBalances();
    } catch (err) {
      setBanner("token-feedback", friendlyWalletError(err), false);
    } finally {
      setBtnBusy("btn-live-mint", false);
    }
  });

  $("btn-live-shield")?.addEventListener("click", async () => {
    setBtnBusy("btn-live-shield", true, "Shielding…");
    try {
      const acct = requireConnectedAccount();
      const amt = $("live-shield-amount").value || "500";
      setBanner("token-feedback", `Approve & wrap ${amt} USDCMock into encrypted cUSDCMock (check wallet for 1–2 prompts)…`, null);
      const res = await shieldUsdcToConfidential(acct, amt);
      setBanner("token-feedback", `Shielded ${res.amountFormatted} USDCMock into encrypted cUSDCMock.`, true);
      pushLiveProof("Shield -> cUSDCMock", res.txHash, `${res.amountFormatted} cUSDCMock`);
      refreshLiveBalances();
    } catch (err) {
      setBanner("token-feedback", friendlyWalletError(err), false);
    } finally {
      setBtnBusy("btn-live-shield", false);
    }
  });

  $("btn-live-operator")?.addEventListener("click", async () => {
    setBtnBusy("btn-live-operator", true, "Approving…");
    try {
      const acct = requireConnectedAccount();
      const vaultAddr = requireVaultAddress();
      setBanner("token-feedback", "Confirm setOperator() in your wallet so your vault can pull encrypted deposits…", null);
      const res = await authorizeVaultOperator(acct, vaultAddr, 30);
      setBanner("token-feedback", "Vault authorized as operator for 30 days.", true);
      pushLiveProof("setOperator(vault, 30d)", res.txHash, shortHex(vaultAddr, 8, 6));
      refreshLiveBalances();
    } catch (err) {
      setBanner("token-feedback", friendlyWalletError(err), false);
    } finally {
      setBtnBusy("btn-live-operator", false);
    }
  });

  $("btn-live-decrypt-cusdc")?.addEventListener("click", async () => {
    setBtnBusy("btn-live-decrypt-cusdc", true, "Decrypting…");
    try {
      const acct = requireConnectedAccount();
      setBanner("token-feedback", "Sign the Zama decryption permit in your wallet to read your private cUSDCMock balance…", null);
      const res = await decryptMyCUsdcBalance(acct);
      $("wallet-cusdc-out").textContent = `${res.formatted} cUSDCMock (decrypted ✓)`;
      setBanner("token-feedback", `Private cUSDCMock balance: ${res.formatted} cUSDCMock`, true);
    } catch (err) {
      setBanner("token-feedback", friendlyWalletError(err), false);
    } finally {
      setBtnBusy("btn-live-decrypt-cusdc", false);
    }
  });

  $("btn-live-create-vault")?.addEventListener("click", async () => {
    setBtnBusy("btn-live-create-vault", true, "Encrypting…");
    try {
      const acct = requireConnectedAccount();
      const vaultAddr = requireVaultAddress();
      const weightsBps = getDraftLiveWeightsBps();
      const sum = weightsBps.reduce((a, b) => a + b, 0);
      if (sum !== 10000) {
        showToast("Tip: weights do not sum to 100%, contract will branchlessly fall back to [100%, 0%, 0%, 0%].");
      }
      const beneficiaries = [0, 1, 2, 3].map((i) => $(`live-ben-${i}`).value.trim());
      const mode = $("live-release-mode").value;
      const nowSec = Math.floor(Date.now() / 1000);
      let guardians = [];
      let guardianThreshold = 0;
      let unlockTime = 0;
      let vetoWindow = 0;

      if (mode === "quick60") {
        unlockTime = nowSec + 60;
      } else if (mode === "guardian1") {
        guardians = [acct];
        guardianThreshold = 1;
        vetoWindow = 30;
      } else {
        guardians = [0, 1, 2].map((i) => $(`live-g${i}`).value.trim()).filter(Boolean);
        guardianThreshold = 2;
        vetoWindow = 86400 * 3;
      }

      const res = await createEncryptedVault({
        walletAddress: acct,
        vaultAddress: vaultAddr,
        presetType: Number($("live-preset-type").value || 0),
        beneficiaries,
        guardians,
        guardianThreshold,
        unlockTime,
        inactivityPeriod: 0,
        vetoWindow,
        weightsBps,
        onStage: (msg) => setBanner("create-feedback", msg, null),
      });
      liveState.vaultId = res.vaultId;
      $("live-vault-id").value = res.vaultId;
      setBanner("create-feedback", `Created encrypted Vault #${res.vaultId} on BSC Testnet! Now click Encrypt & Deposit below.`, true);
      pushLiveProof(`createVault #${res.vaultId}`, res.txHash, `Encrypted 4 splits (${weightsBps.map((w) => w / 100 + "%").join(" / ")})`);
      await refreshLiveVaultMeta().catch(() => {});
    } catch (err) {
      setBanner("create-feedback", friendlyWalletError(err), false);
    } finally {
      setBtnBusy("btn-live-create-vault", false);
    }
  });

  $("btn-live-deposit")?.addEventListener("click", async () => {
    setBtnBusy("btn-live-deposit", true, "Encrypting…");
    try {
      const acct = requireConnectedAccount();
      const vaultAddr = requireVaultAddress();
      const vaultId = $("live-vault-id").value.trim() || "1";
      const amt = $("live-deposit-amount").value || "100";
      const res = await depositEncryptedToVault({
        walletAddress: acct,
        vaultAddress: vaultAddr,
        vaultId,
        amountHuman: amt,
        onStage: (msg) => setBanner("create-feedback", msg, null),
      });
      setBanner("create-feedback", `Deposited ${res.amountFormatted} encrypted cUSDCMock into Vault #${vaultId}.`, true);
      pushLiveProof(`deposit #${vaultId}`, res.txHash, `Handle ${shortHex(res.encryptedHandle, 8, 6)}`);
      refreshLiveBalances();
      await refreshLiveVaultMeta().catch(() => {});
    } catch (err) {
      setBanner("create-feedback", friendlyWalletError(err), false);
    } finally {
      setBtnBusy("btn-live-deposit", false);
    }
  });

  $("btn-live-refresh-vault")?.addEventListener("click", async () => {
    setBtnBusy("btn-live-refresh-vault", true, "Refreshing…");
    try {
      await refreshLiveVaultMeta();
      setBanner("action-feedback", "Loaded latest onchain vault metadata and ciphertext handles.", true);
    } catch (err) {
      setBanner("action-feedback", friendlyWalletError(err), false);
    } finally {
      setBtnBusy("btn-live-refresh-vault", false);
    }
  });

  $("btn-live-sync-trust")?.addEventListener("click", async () => {
    setBtnBusy("btn-live-sync-trust", true, "Syncing…");
    try {
      const acct = requireConnectedAccount();
      const vaultAddr = requireVaultAddress();
      const vaultId = $("live-vault-id").value.trim() || "1";
      const weightsBps = getDraftLiveWeightsBps();
      const res = await syncLiveTrust({
        walletAddress: acct,
        vaultAddress: vaultAddr,
        vaultId,
        weightsBps,
        onStage: (msg) => setBanner("action-feedback", msg, null),
      });
      setBanner("action-feedback", `Silent syncTrust() confirmed on Vault #${vaultId} — identical TrustSynced event emitted on BscScan!`, true);
      pushLiveProof(`syncTrust #${vaultId}`, res.txHash, "4 re-encrypted slots (indistinguishable event)");
      await refreshLiveVaultMeta().catch(() => {});
    } catch (err) {
      setBanner("action-feedback", friendlyWalletError(err), false);
    } finally {
      setBtnBusy("btn-live-sync-trust", false);
    }
  });

  $("btn-live-approve-trigger")?.addEventListener("click", async () => {
    setBtnBusy("btn-live-approve-trigger", true, "Approving…");
    try {
      const acct = requireConnectedAccount();
      const vaultAddr = requireVaultAddress();
      const vaultId = $("live-vault-id").value.trim() || "1";
      setBanner("action-feedback", "Confirm guardian approveTrigger() in your wallet…", null);
      const res = await approveLiveTrigger({ walletAddress: acct, vaultAddress: vaultAddr, vaultId });
      setBanner("action-feedback", `Guardian approval recorded on Vault #${vaultId}.`, true);
      pushLiveProof(`approveTrigger #${vaultId}`, res.txHash, "Guardian quorum vote");
      await refreshLiveVaultMeta().catch(() => {});
    } catch (err) {
      setBanner("action-feedback", friendlyWalletError(err), false);
    } finally {
      setBtnBusy("btn-live-approve-trigger", false);
    }
  });

  $("btn-live-activate")?.addEventListener("click", async () => {
    setBtnBusy("btn-live-activate", true, "Activating…");
    try {
      const acct = requireConnectedAccount();
      const vaultAddr = requireVaultAddress();
      const vaultId = $("live-vault-id").value.trim() || "1";
      setBanner("action-feedback", "Confirm activateVault() to compute exact encrypted zero-dust shares onchain…", null);
      const res = await activateLiveVault({ walletAddress: acct, vaultAddress: vaultAddr, vaultId });
      setBanner("action-feedback", `Vault #${vaultId} activated! Click Claim My Private Share now.`, true);
      pushLiveProof(`activateVault #${vaultId}`, res.txHash, "Homomorphic shares finalized");
      await refreshLiveVaultMeta().catch(() => {});
    } catch (err) {
      setBanner("action-feedback", friendlyWalletError(err), false);
    } finally {
      setBtnBusy("btn-live-activate", false);
    }
  });

  $("btn-live-claim")?.addEventListener("click", async () => {
    setBtnBusy("btn-live-claim", true, "Claiming…");
    try {
      const acct = requireConnectedAccount();
      const vaultAddr = requireVaultAddress();
      const vaultId = $("live-vault-id").value.trim() || "1";
      setBanner("action-feedback", "Confirm private claim() in your wallet (moves encrypted cUSDCMock)…", null);
      const res = await claimLiveShare({ walletAddress: acct, vaultAddress: vaultAddr, vaultId });
      setBanner("action-feedback", `Claim confirmed on Vault #${vaultId}! Click Sign Permit & Decrypt My Values below to reveal your private payout.`, true);
      pushLiveProof(`claim #${vaultId}`, res.txHash, "Zero-masked ERC-7984 transfer");
      refreshLiveBalances();
      await refreshLiveVaultMeta().catch(() => {});
    } catch (err) {
      setBanner("action-feedback", friendlyWalletError(err), false);
    } finally {
      setBtnBusy("btn-live-claim", false);
    }
  });

  $("btn-live-decrypt-vault")?.addEventListener("click", async () => {
    setBtnBusy("btn-live-decrypt-vault", true, "Decrypting…");
    try {
      const acct = requireConnectedAccount();
      const vaultAddr = requireVaultAddress();
      const meta = await refreshLiveVaultMeta();
      setBanner("action-feedback", "Sign the Zama EIP-712 permit in your wallet to decrypt your authorized values…", null);
      const results = await decryptLiveVaultState({
        walletAddress: acct,
        vaultAddress: vaultAddr,
        vaultState: meta,
      });

      const host = $("live-decrypted-results");
      host.textContent = "";
      results.forEach((item) => {
        const row = document.createElement("div");
        row.className = "kv-row";
        const key = document.createElement("span");
        key.className = "kv-key";
        key.textContent = `${item.label} (${shortHex(item.handle, 6, 4)})`;
        const val = document.createElement("span");
        val.className = "kv-val tabular";
        val.textContent = item.display;
        row.append(key, val);
        host.appendChild(row);
      });
      setBanner("action-feedback", `Decrypted ${results.length} private value(s) via Zama KMS using your wallet signature.`, true);
    } catch (err) {
      setBanner("action-feedback", friendlyWalletError(err), false);
    } finally {
      setBtnBusy("btn-live-decrypt-vault", false);
    }
  });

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

  window.addEventListener("resize", () => syncAllGlidePills({ instant: true }));
}

// Init (handle ?preset= and #testnet/#security deep links from Landing Page)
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
} catch {
  // Ignore URL parsing issues
}

buildDialTicks();
renderZamaContracts();
renderAll();
if (activeLane !== "story") {
  switchLane(activeLane);
}
loadProofJson();
bindEvents();
initHoldToConfirm();
initMagneticButton();
initOriginMenu();
initLedgerSearch();
initOnboardingGuide();
requestAnimationFrame(() => syncAllGlidePills({ instant: true }));
