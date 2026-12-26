// SilentWill Landing Page: Stateless URL guard + subtle tactile motion

function sanitizeUrlWalletParams() {
  try {
    const url = new URL(window.location.href);
    const sensitive = [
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
    let dirty = false;
    for (const key of sensitive) {
      if (url.searchParams.has(key)) {
        url.searchParams.delete(key);
        dirty = true;
      }
    }
    if (/^#?0x[a-fA-F0-9]{40}$/.test(url.hash)) {
      url.hash = "";
      dirty = true;
    }
    if (dirty) {
      window.history.replaceState({}, document.title, url.pathname + url.search + url.hash);
    }
  } catch {
    // Ignore malformed URL edge cases
  }
}

sanitizeUrlWalletParams();

const prefersReduced =
  typeof window !== "undefined" &&
  window.matchMedia &&
  window.matchMedia("(prefers-reduced-motion: reduce)").matches;

if (!prefersReduced) {
  // Subtle magnetic pull on primary Launch App CTAs
  document.querySelectorAll("[data-magnetic]").forEach((el) => {
    el.addEventListener("pointermove", (e) => {
      if (e.pointerType !== "mouse") return;
      const r = el.getBoundingClientRect();
      const dx = (e.clientX - (r.left + r.width / 2)) * 0.14;
      const dy = (e.clientY - (r.top + r.height / 2)) * 0.18;
      el.style.transform = `translate3d(${dx.toFixed(1)}px, ${dy.toFixed(1)}px, 0)`;
    });
    el.addEventListener("pointerleave", () => {
      el.style.transform = "translate3d(0, 0, 0)";
    });
  });

  // Gentle velocity tilt on the hero vault preview card (desktop pointer only)
  const card = document.getElementById("vault-showcase");
  if (card) {
    card.addEventListener("pointermove", (e) => {
      if (e.pointerType !== "mouse") return;
      const r = card.getBoundingClientRect();
      const px = (e.clientX - r.left) / r.width - 0.5;
      const py = (e.clientY - r.top) / r.height - 0.5;
      const rx = (-py * 4.5).toFixed(2);
      const ry = (px * 5.5).toFixed(2);
      card.style.transform = `perspective(900px) rotateX(${rx}deg) rotateY(${ry}deg)`;
    });
    card.addEventListener("pointerleave", () => {
      card.style.transform = "perspective(900px) rotateX(0deg) rotateY(0deg)";
    });
  }
}
