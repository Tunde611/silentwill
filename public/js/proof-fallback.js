// Bundled static proof fallback imported directly into app.js so the
// Verification & Artifact Proof card never hangs on "Loading proof.json...".
// Mirrors public/proof.json and refreshes automatically if /proof.json updates.

export const PROOF_FALLBACK = Object.freeze({
  project: "SilentWill",
  track: "Zama: Confidential Onchain Finance (BNB Chain Privacy Hackathon)",
  updatedAt: "2026-12-26T06:09:00Z",
  repository: "https://github.com/Tunde611/silentwill",
  contract: {
    name: "SilentWillVault",
    file: "contracts/contracts/SilentWillVault.sol",
    solidity: "0.8.27",
    viaIR: true,
    evmTarget: "cancun",
    configBase: "ZamaMultiChainConfig",
    tokenStandard: "ERC-7984",
    maxSlots: 4,
    maxGuardians: 3,
    totalBps: 10000,
    bytecodeChars: 25448,
    sha256: "80686e36908d87163e24c13146eb4c2b6d284eb160def6c7555e1e85831033ab",
  },
  localVerification: {
    suite: "tests/silentwill.spec.mjs",
    runner: "node --test",
    total: 10,
    passed: 10,
    failed: 0,
    durationMs: 212,
    hardhatFhevmSuite: "3/3 passed (solc 0.8.27 + @fhevm/hardhat-plugin-v3 0.14.2)",
    invariantsCovered: [
      "Static Solidity & ABI parity check (19 functions, 10 events, ZamaMultiChainConfig)",
      "Hardhat FHEVM encrypted test: 3 presets + encrypted deposit + user decryption",
      "Hardhat FHEVM encrypted test: branchless invalid sum & uint16 wraparound no-op on syncTrust",
      "Hardhat FHEVM encrypted test: 2-of-3 guardian quorum, veto epoch reset, zero-masked 0% claim, exact 10,000,003 dust conservation & ACL isolation",
      "Grantor cancelAndReclaim() full refund before activation",
    ],
  },
  bscTestnet: {
    chainId: 97,
    explorerBaseUrl: "https://testnet.bscscan.com",
    status: "ready_for_1click_wallet_deploy",
    note: "No fake transaction hashes. Real compiled SilentWillVault artifact and real @zama-fhe/sdk 3.10.0 browser WASM bundle are live in the BSC Testnet console so you deploy directly with your own MetaMask tBNB without sharing private keys.",
    zamaOfficialContracts: {
      usdcMock: "0xF468c93b4F9c5Fc72698d0674B7C5c61ceD124DC",
      usdcMockMintVerified: "mint(address,uint256)",
      cUsdcMock: "0xbD875FBC6048461f703691793049Da082CeF9e78",
      wrappersRegistry: "0x84c5B9669b1BA109D31096c64AFEF1473Ac4Db43",
      relayerUrl: "https://relayer.testnet.zama.org",
      sdkVersion: "@zama-fhe/sdk 3.10.0",
    },
    vaultAddress: null,
    txs: {
      createVault: null,
      syncTrust: null,
      claim: null,
    },
    transactions: [],
  },
});
