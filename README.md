# SilentWill

**Confidential Programmable Trusts & Emergency Recovery on BNB Chain — powered by Zama FHEVM & ERC-7984.**

Built for the **BNB Chain Privacy Hackathon — Zama Track** (*Confidential Onchain Finance*, \$10,000 in cUSDT, up to 5 winners).

- **Live Web App (Landing Page -> Launch App):** https://silentwill-824579265340.europe-west2.run.app
- **Public GitHub Repository:** https://github.com/Tunde611/silentwill

---

## App Experience

- **`/` — Landing Page:** Gold crest emblem, plain-English overview, 3-step explainer, 3 preset launch links, honest privacy summary, and **Launch App →** button.
- **`/app` — Interactive App:**
  - **Vault Story Mode** (zero-risk pretend demo) with a 12-step blurred single-button spotlight onboarding tour.
  - **Live BSC Testnet Studio (Chain 97):** Self-hosted `@zama-fhe/sdk` `3.10.0` browser WASM bundle + compiled `SilentWillVault` artifact allowing **1-click MetaMask deployment using your own `tBNB`** (zero private keys shared), `USDCMock` minting, shielding into `cUSDCMock`, `setOperator`, encrypted vault creation (`euint16[4]` splits), encrypted deposits (`euint64`), silent `syncTrust()`, unlock/activate, zero-masked private `claim()`, and real wallet-signed Zama KMS decryption.
  - **Security & Proof Tab:** Honest privacy boundary matrix, limitations, and live `proof.json` verification status.

---

## Verification Status

| Check | Status |
|---|---|
| `node --test tests/silentwill.spec.mjs` | **10 / 10 passed** (static ABI parity + exact-arithmetic FHEVM state-machine & ACL suite) |
| Hardhat 3 + `@fhevm/solidity` `0.14.9` compile (`solc 0.8.27`, `viaIR: true`) | **Compiled cleanly** (`SilentWillVault.artifact.json`, 25,448 bytecode chars) |
| Hardhat 3 + `@fhevm/hardhat-plugin-v3` `0.14.2` encrypted tests | **3 / 3 passed** (3 presets, encrypted deposit, branchless sum/uint16 overflow no-op, 2-of-3 guardian quorum, veto epoch reset, zero-masked 0% claim, exact `10_000_003` dust conservation, selective auditor disclosure, negative ACL refusal) |
| `@zama-fhe/sdk` `3.10.0` browser ESM + self-hosted WASM bundle | **Built cleanly** (`public/vendor/zama-sdk.bundle.mjs` + SHA-256-matched WASM binaries) |
| Live BSC Testnet `USDCMock` mint verification | **Confirmed `mint(address,uint256)` via `eth_call`** |

---

## Official Zama BSC Testnet Contracts (Chain ID 97)

- **USDCMock (6-decimal ERC-20):** `0xF468c93b4F9c5Fc72698d0674B7C5c61ceD124DC`
- **cUSDCMock (ERC-7984 Confidential):** `0xbD875FBC6048461f703691793049Da082CeF9e78`
- **Wrappers Registry:** `0x84c5B9669b1BA109D31096c64AFEF1473Ac4Db43`
- **Zama Testnet Relayer:** `https://relayer.testnet.zama.org`

---

## Quick Start (1-Click Browser Deployment — No Coding Needed)

1. Open https://silentwill-824579265340.europe-west2.run.app and click **Launch App**.
2. Switch to the **BSC Testnet** tab and connect MetaMask or Rabby on **BNB Smart Chain Testnet (Chain ID 97)**.
3. Click **Deploy SilentWillVault (1-Click)** — MetaMask deploys directly using your own `tBNB` (**never share your private key or send `tBNB` to anyone**).
4. Run **Mint Free USDCMock → Shield into cUSDCMock → Authorize Vault (`setOperator`) → Encrypt Splits & Create Vault → Encrypt & Deposit**.
5. Wait 60 seconds (in Quick Solo Test mode) or use guardian approval, click **Activate Vault → Claim My Private Share → Sign Permit & Decrypt My Values**.

### Local Development

```bash
# Run web app locally (zero external dependencies)
npm start

# Run automated contract & invariant tests
npm test
```

## License

MIT
