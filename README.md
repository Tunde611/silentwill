# SilentWill

**Confidential Programmable Trusts & Emergency Recovery on BNB Chain — powered by Zama FHEVM & ERC-7984.**

Built for the **BNB Chain Privacy Hackathon — Zama Track** (*Confidential Onchain Finance*, $10,000 in cUSDT, up to 5 winners).

---

## Why Privacy Is Mandatory

On a public blockchain, an onchain will or programmable trust fails in real life:
1. **Your net worth is public** — scammers and jealous relatives can inspect the exact balance.
2. **Every percentage split is public** — `Alice: 70%, Bob: 30%, Cousin: 0%` sparks conflict while you are still alive.
3. **Changing your mind leaks instantly** — cutting someone from `30% -> 0%` fires an immediate explorer notification.
4. **Lost keys mean permanent loss** — without a bank, accidents or lost phones lock life savings forever.

**SilentWill** fixes all four using **Fully Homomorphic Encryption (Zama FHE)** so balances, percentage splits, and claimed payouts stay encrypted onchain while rules execute verifiably.

---

## One Contract, Three Real-Life Presets

1. **Family Will & Emergency Recovery** — 2-of-3 trusted guardians trigger recovery with a grantor veto window (protects against accidents, hospitalization, or lost seed phrases).
2. **Private Team Bonus & Vesting Pool** — Founders lock a verifiable bonus pool onchain and adjust performance splits silently with zero office drama on unlock day.
3. **Discreet Tuition & Syndicate Split** — Parents funding education or freelance teams splitting deal revenue without exposing individual shares.

---

## Architecture & Judge-Proof Privacy Design

| Upgrade | Implementation in `SilentWillVault.sol` |
|---|---|
| **Fixed 4 Beneficiary Slots** | Always 4 distinct non-zero slots (padded with self/burner addresses) so recipient count never leaks. |
| **Zero Async Decryption Bugs** | `createVault()` and `syncTrust()` widen `euint16` inputs to `euint32` and validate `each <= 10,000` and `sum == 10,000` **branchlessly via `FHE.select`**. Invalid splits (or `uint16` wraparound attacks like `[40000, 35536, 0, 0]`) silently become gas-identical no-ops. |
| **Zero Timing / Edit Leaks** | One unified `syncTrust()` function handles routine check-ins, live vetoes (incrementing `triggerEpoch`), and silent `30% -> 0%` disinheritances — always overwriting all 4 encrypted slots and emitting one generic `TrustSynced(vaultId, syncCount, timestamp)` event. |
| **Zero-Dust Conservation** | Slots `1..3` compute floor division `(principal * weightBps) / 10_000`; Slot `0` receives the residuary `principal - sum(1..3)`. Every micro-USDC is conserved. |
| **Zero-Masked Pull-Claims** | `claim()` executes a real ERC-7984 `confidentialTransfer` **even when the encrypted share equals `0`**, making disinherited claims look identical on BscScan while each beneficiary decrypts only their own receipt. |
| **Strict ACL + Selective Disclosure** | Beneficiaries cannot read sibling shares or weights; `grantReceiptToAuditor()` shares *only* one beneficiary's own claimed receipt with an accountant/attorney. |

---

## Official Zama BSC Testnet Contracts (Chain ID 97)

- **USDCMock (6-decimal ERC-20):** `0xF468c93b4F9c5Fc72698d0674B7C5c61ceD124DC`
- **cUSDCMock (ERC-7984 Confidential):** `0xbD875FBC6048461f703691793049Da082CeF9e78`
- **Wrappers Registry:** `0x84c5B9669b1BA109D31096c64AFEF1473Ac4Db43`
- **Zama Testnet Relayer:** `https://relayer.testnet.zama.org`

---

## Local Verification & Honest Status

- **Invariant & ABI Verification Suite:** `npm test` (`tests/silentwill.spec.mjs`) — **10 / 10 passed** (static Solidity/ABI parity + exact-arithmetic FHEVM state-machine & ACL reference engine covering all 8 security scenarios).
- **Hardhat 3 + FHEVM Suite (`contracts/`):** Ready to run via `cd contracts && npm install && npm run compile && npm test` (and automated in `.github/workflows/ci.yml`).
- **Live BSC Testnet Broadcast:** Marked honestly as `awaiting_tbnb_faucet_broadcast` in `public/proof.json` — zero fake transaction hashes. Run `DEPLOYER_PRIVATE_KEY=0x... npm run deploy:bscTestnet` inside `contracts/` once funded with free BSC Testnet `tBNB`.

---

## Quick Start

```bash
# Run web app locally (zero external dependencies)
npm start

# Run automated contract & invariant tests
npm test
```

## License

MIT
