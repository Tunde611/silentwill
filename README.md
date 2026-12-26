# SilentWill

**Confidential Programmable Trusts & Emergency Recovery on BNB Chain, powered by Zama FHEVM & ERC-7984.**

Built for the **BNB Chain Privacy Hackathon: Zama Track** (*Confidential Onchain Finance*).

- **Live Web App (Landing Page -> Launch App):** https://silentwill-824579265340.europe-west2.run.app
- **Public GitHub Repository:** https://github.com/Tunde611/silentwill
- **Shared `SilentWillVault` Contract (BSC Testnet, Chain ID 97):** [`0x63EA7fEAfCcaE005667Ca3eeB1DEeb5618EC8d81`](https://testnet.bscscan.com/address/0x63EA7fEAfCcaE005667Ca3eeB1DEeb5618EC8d81) (trustless multi-vault contract with zero global admin or owner privileges)

---

## App Experience

- **`/`: Landing Page:** Gold crest emblem, plain-English overview, 3-step explainer, 3 preset launch links, honest privacy summary, and **Launch App →** button.
- **`/app`: Interactive App:**
  - **Interactive Sandbox Vault (Story Mode):** Auto-launching **3-step spotlight onboarding guide**, 55/45 desktop split comparing Vault Controls against Public vs. Private Lens side-by-side, **Live 4-Slot Ciphertext Re-Randomization Diff** (proving a routine check-in and a silent `30% -> 0%` cut emit identical `TrustSynced` receipts), **Interactive Scoped Auditor View** modal, **Preview Beneficiary Alert** toggle, 1-click **Check In Now** + `.ics` calendar reminder, and a **Zero-Leak Printable Emergency Claim Kit**.
  - **Live BSC Testnet Studio (Chain 97):** Self-hosted `@zama-fhe/sdk` `3.10.0` browser WASM bundle auto-attached to our shared Chain 97 `SilentWillVault` contract (`0x63EA...8d81`), 1-click **Mint & Wrap Free cUSDCMock**, 4-stage live FHE progress indicator, local-only browser wallet nicknames (never stored onchain or in Safe Links), and **Zero-Link Claim Profile Auto-Discovery** (connect any beneficiary or guardian wallet on any browser to scan vaults `1..N` via direct view calls and approve, unlock, claim, and decrypt directly inside the Claim Profile drawer).
  - **Security & Proof Tab:** Honest privacy boundary matrix, **Why BNB Chain?** callout, limitations, and live `proof.json` verification status with bundled fallback.

---

## Verification Status

| Check | Status |
|---|---|
| `node --test tests/silentwill.spec.mjs` | **10 / 10 passed** (static ABI parity + exact-arithmetic FHEVM state-machine & ACL suite) |
| Hardhat 3 + `@fhevm/solidity` `0.14.9` compile (`solc 0.8.27`, `viaIR: true`) | **Compiled cleanly** (`SilentWillVault.artifact.json`, 25,448 bytecode chars) |
| Hardhat 3 + `@fhevm/hardhat-plugin-v3` `0.14.2` encrypted tests | **3 / 3 passed** (3 presets, encrypted deposit, branchless sum/uint16 overflow no-op, 2-of-3 guardian quorum, veto epoch reset, zero-masked 0% claim, exact `10_000_003` dust conservation, selective auditor disclosure, negative ACL refusal) |
| `@zama-fhe/sdk` `3.10.0` browser ESM + self-hosted WASM bundle | **Built cleanly** (`public/vendor/zama-sdk.bundle.mjs` + SHA-256-matched WASM binaries) |
| Shared Chain 97 `SilentWillVault` contract | **Deployed at `0x63EA7fEAfCcaE005667Ca3eeB1DEeb5618EC8d81`** (zero global admin/owner privileges; per-vault grantor isolation) |

---

## BNB Smart Chain Testnet Contracts (Chain ID 97)

- **SilentWillVault (Shared Multi-Vault):** [`0x63EA7fEAfCcaE005667Ca3eeB1DEeb5618EC8d81`](https://testnet.bscscan.com/address/0x63EA7fEAfCcaE005667Ca3eeB1DEeb5618EC8d81)
- **USDCMock (6-decimal ERC-20):** `0xF468c93b4F9c5Fc72698d0674B7C5c61ceD124DC`
- **cUSDCMock (ERC-7984 Confidential):** `0xbD875FBC6048461f703691793049Da082CeF9e78`
- **Wrappers Registry:** `0x84c5B9669b1BA109D31096c64AFEF1473Ac4Db43`
- **Zama Testnet Relayer:** `https://relayer.testnet.zama.org`

---

## Quick Start for Judges (Zero External Token Hunting)

1. Open https://silentwill-824579265340.europe-west2.run.app and click **Launch App**.
2. Explore **Vault Story** immediately (no wallet needed): click **Quietly cut Slot 2 (30% -> 0%)**, compare the **4-Slot Ciphertext Handles** diff against **Check In Now**, and toggle **Preview Beneficiary Alert**.
3. Switch to the **BSC Testnet** tab and connect MetaMask or Rabby on **BNB Smart Chain Testnet (Chain ID 97)**.
4. Grab free `tBNB` gas via the **Need tBNB? Faucet** link (the only external faucet needed), then tap **Mint & Wrap Free cUSDCMock (\$500)** inside Step 1 to auto-mint, shield, and authorize the pre-attached shared contract (`0x63EA...8d81`).
5. Create & lock a vault in Step 2 (optional local-only names stay in your browser only).
6. Connect a beneficiary or guardian wallet on any browser: **Claim Profile** automatically scans vaults `1..N`, alerts them, and lets them approve, unlock, claim, and reveal only their own private payout directly from the drawer.

### Local Development

```bash
# Run web app locally (zero external dependencies)
npm start

# Run automated contract & invariant tests
npm test
```

## License

MIT
