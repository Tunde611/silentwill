// Lazy-loaded real Zama FHEVM (@zama-fhe/sdk 3.10.0) & viem integration
// for live BNB Smart Chain Testnet (Chain ID 97) operations.
// Zero wallet addresses are ever stored in URLs, cookies, or localStorage.

import { PROOF_FALLBACK } from "./proof-fallback.js";

export const OFFICIAL_USDC_MOCK = "0xF468c93b4F9c5Fc72698d0674B7C5c61ceD124DC";
export const OFFICIAL_CUSDC_MOCK = "0xbD875FBC6048461f703691793049Da082CeF9e78";
export const BSC_TESTNET_RPC = "https://data-seed-prebsc-1-s1.bnbchain.org:8545";
export const BSC_TESTNET_EXPLORER = "https://testnet.bscscan.com";
export const ZERO_HANDLE = "0x" + "0".repeat(64);
// Optional shared BNB Testnet SilentWillVault contract address (pinned once deployed on Chain 97)
export const SHARED_DEMO_VAULT_CONTRACT = PROOF_FALLBACK.bscTestnet?.vaultAddress || "";
export const DEFAULT_VAULT_CONTRACT = SHARED_DEMO_VAULT_CONTRACT;

const ERC20_MINT_ABI = [
  {
    type: "function",
    name: "mint",
    stateMutability: "nonpayable",
    inputs: [
      { name: "to", type: "address" },
      { name: "amount", type: "uint256" },
    ],
    outputs: [],
  },
  {
    type: "function",
    name: "balanceOf",
    stateMutability: "view",
    inputs: [{ name: "account", type: "address" }],
    outputs: [{ name: "", type: "uint256" }],
  },
  {
    type: "function",
    name: "decimals",
    stateMutability: "view",
    inputs: [],
    outputs: [{ name: "", type: "uint8" }],
  },
];

const CUSDC_READ_ABI = [
  {
    type: "function",
    name: "confidentialBalanceOf",
    stateMutability: "view",
    inputs: [{ name: "account", type: "address" }],
    outputs: [{ name: "", type: "bytes32" }],
  },
  {
    type: "function",
    name: "isOperator",
    stateMutability: "view",
    inputs: [
      { name: "holder", type: "address" },
      { name: "spender", type: "address" },
    ],
    outputs: [{ name: "", type: "bool" }],
  },
];

// Module-level singletons so re-initializing ZamaSDK on reconnect never hits
// "FhevmRuntime config has already been set and cannot be changed."
const LOCATE_WASM_FILE = (filename) =>
  new URL(`/vendor/wasm/${filename}`, window.location.origin);

const ZAMA_RUNTIME = Object.freeze({
  singleThread: true,
  wasmAssetLoadMode: "verified-blob",
  locateFile: LOCATE_WASM_FILE,
});

let bundlePromise = null;
let artifactPromise = null;
let sdkCache = null; // { address, sdk, publicClient, walletClient }
let readClientCache = null;

async function loadBundle() {
  if (!bundlePromise) {
    bundlePromise = import("/vendor/zama-sdk.bundle.mjs").catch((err) => {
      bundlePromise = null;
      throw err;
    });
  }
  return bundlePromise;
}

export async function loadVaultArtifact() {
  if (!artifactPromise) {
    artifactPromise = (async () => {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 10_000);
      try {
        const res = await fetch("/abi/SilentWillVault.artifact.json", {
          signal: controller.signal,
        });
        if (!res.ok) throw new Error(`Could not load SilentWillVault artifact (HTTP ${res.status})`);
        const data = await res.json();
        if (!data?.abi || !data?.bytecode || !data.bytecode.startsWith("0x60")) {
          throw new Error("Compiled SilentWillVault artifact is missing valid bytecode.");
        }
        return data;
      } catch (err) {
        if (err?.name === "AbortError") {
          throw new Error("Timed out loading SilentWillVault artifact after 10s.");
        }
        throw err;
      } finally {
        clearTimeout(timeoutId);
      }
    })().catch((err) => {
      artifactPromise = null;
      throw err;
    });
  }
  return artifactPromise;
}

function validateWeightsBps(weightsBps) {
  if (!Array.isArray(weightsBps) || weightsBps.length !== 4) {
    throw new Error("Exactly 4 split weights are required.");
  }
  return weightsBps.map((v, i) => {
    const n = Number(v);
    if (!Number.isFinite(n) || !Number.isInteger(n) || n < 0 || n > 10000) {
      throw new Error(`Invalid split percentage for Person ${i + 1}: must be between 0% and 100%.`);
    }
    return n;
  });
}

async function getReadClient() {
  if (readClientCache) return readClientCache;
  const mod = await loadBundle();
  readClientCache = mod.createPublicClient({
    chain: mod.viemBscTestnet,
    transport: mod.http(BSC_TESTNET_RPC, { timeout: 15_000 }),
  });
  return readClientCache;
}

export function resetZamaSession() {
  if (sdkCache?.sdk) {
    try {
      sdkCache.sdk.terminate();
    } catch {
      // Best-effort cleanup
    }
  }
  sdkCache = null;
}

export function friendlyWalletError(err) {
  const msg = String(err?.shortMessage || err?.message || err || "Unknown error");
  if (/user rejected|user denied|rejected the request|4001/i.test(msg)) {
    return "You canceled the wallet prompt. No transaction was sent.";
  }
  if (/insufficient funds/i.test(msg)) {
    return "Not enough tBNB for gas in this wallet. Grab a small amount from a free BSC Testnet faucet.";
  }
  if (/chain.*97|switch.*network|mismatch/i.test(msg)) {
    return "Please switch your wallet to BNB Smart Chain Testnet (Chain ID 97) first.";
  }
  if (/ERC7984UnauthorizedSpender|UnauthorizedOperator/i.test(msg)) {
    return "Your safe needs operator approval first. Click 'Mint & Wrap Free cUSDCMock' in Step 1 and try again.";
  }
  if (/InvalidBeneficiaries/i.test(msg)) {
    return "All 4 recipient addresses must be valid, distinct, non-zero 0x addresses.";
  }
  if (/InvalidGuardians/i.test(msg)) {
    return "Guardian addresses must be valid, distinct, non-zero 0x addresses, and threshold cannot exceed guardian count.";
  }
  if (/InvalidState/i.test(msg)) {
    return "This vault is not in the right state for that action. Click Refresh to check its latest status.";
  }
  if (/KEY_URL|Failed to fetch|NetworkError|CSP|Content Security Policy/i.test(msg)) {
    return "Could not reach the Zama encryption service or BNB Testnet RPC. Wait a few seconds and try again.";
  }
  if (/TriggerNotReady/i.test(msg)) {
    return "This vault isn't ready to activate yet. Wait for the unlock countdown or guardian approval first.";
  }
  if (/NotBeneficiary/i.test(msg)) {
    return "Your connected wallet is not one of this vault's 4 recipient slots.";
  }
  if (/AlreadyClaimed/i.test(msg)) {
    return "This slot has already claimed its encrypted share.";
  }
  if (/AlreadyApprovedEpoch/i.test(msg)) {
    return "This guardian already approved the current epoch.";
  }
  if (/NotGuardian/i.test(msg)) {
    return "Your connected wallet is not a guardian on this vault.";
  }
  if (/NotGrantor/i.test(msg)) {
    return "Only the vault creator (grantor) can call this action.";
  }
  if (/VaultNotFound/i.test(msg)) {
    return "No vault with that ID exists on this contract yet.";
  }
  if (/MissingReleasePath/i.test(msg)) {
    return "Choose a release path (scheduled unlock, guardian threshold, or inactivity period).";
  }
  return msg.length > 220 ? msg.slice(0, 220) + "..." : msg;
}

function normalizeLiveAddress(mod, raw, label = "address") {
  const trimmed = String(raw || "").trim();
  if (!/^0x[a-fA-F0-9]{40}$/.test(trimmed) || /^0x0{40}$/i.test(trimmed)) {
    throw new Error(`Invalid ${label}: ${trimmed || "(empty)"}`);
  }
  return mod.getAddress(trimmed.toLowerCase());
}

async function ensureChain97() {
  if (typeof window === "undefined" || !window.ethereum) {
    throw new Error("No browser wallet detected. Open this site in MetaMask or Rabby.");
  }
  const chainHex = await window.ethereum.request({ method: "eth_chainId" });
  const dec = Number.parseInt(chainHex, 16);
  if (dec !== 97) {
    throw new Error(`Wrong network (Chain ${dec}). Switch to BNB Smart Chain Testnet (Chain ID 97).`);
  }
}

export async function getZamaSession(walletAddress) {
  await ensureChain97();
  const mod = await loadBundle();
  const account = normalizeLiveAddress(mod, walletAddress, "connected wallet address");
  if (sdkCache && sdkCache.address.toLowerCase() === account.toLowerCase()) {
    return { ...sdkCache, mod };
  }
  resetZamaSession();

  const publicClient = mod.createPublicClient({
    chain: mod.viemBscTestnet,
    transport: mod.http(BSC_TESTNET_RPC, { timeout: 20_000 }),
  });
  const walletClient = mod.createWalletClient({
    account,
    chain: mod.viemBscTestnet,
    transport: mod.custom(window.ethereum),
  });

  const config = mod.createConfig({
    chains: [mod.zamaBscTestnet],
    publicClient,
    walletClient,
    ethereum: window.ethereum,
    relayers: {
      [mod.zamaBscTestnet.id]: mod.web({ offloadEncrypt: false }),
    },
    storage: mod.memoryStorage,
    runtime: ZAMA_RUNTIME,
  });

  const sdk = new mod.ZamaSDK(config);
  sdkCache = { address: account, sdk, publicClient, walletClient };
  return { ...sdkCache, mod };
}

export async function readLiveBalances(walletAddress, vaultAddress = "") {
  const mod = await loadBundle();
  const publicClient = await getReadClient();
  const account = normalizeLiveAddress(mod, walletAddress, "wallet address");
  const hasValidVault = isValidLiveAddress(vaultAddress);
  const vaultAddr = hasValidVault ? normalizeLiveAddress(mod, vaultAddress, "vault address") : "";

  const [tbnbWei, usdcRaw, cUsdcHandle, isOp] = await Promise.all([
    publicClient.getBalance({ address: account }),
    publicClient.readContract({
      address: OFFICIAL_USDC_MOCK,
      abi: ERC20_MINT_ABI,
      functionName: "balanceOf",
      args: [account],
    }),
    publicClient.readContract({
      address: OFFICIAL_CUSDC_MOCK,
      abi: CUSDC_READ_ABI,
      functionName: "confidentialBalanceOf",
      args: [account],
    }),
    vaultAddr
      ? publicClient
          .readContract({
            address: OFFICIAL_CUSDC_MOCK,
            abi: CUSDC_READ_ABI,
            functionName: "isOperator",
            args: [account, vaultAddr],
          })
          .catch(() => false)
      : Promise.resolve(false),
  ]);

  return {
    tbnbWei,
    usdcRaw,
    usdcFormatted: mod.formatUnits(usdcRaw, 6),
    cUsdcHandle: String(cUsdcHandle || ZERO_HANDLE),
    isOperator: Boolean(isOp),
  };
}

export async function deploySilentWillVault(walletAddress) {
  const { publicClient, walletClient, mod } = await getZamaSession(walletAddress);
  const artifact = await loadVaultArtifact();
  const txHash = await walletClient.deployContract({
    abi: artifact.abi,
    bytecode: artifact.bytecode,
    args: [normalizeLiveAddress(mod, OFFICIAL_CUSDC_MOCK, "cUSDCMock address")],
  });
  const receipt = await publicClient.waitForTransactionReceipt({ hash: txHash });
  if (receipt.status !== "success" || !receipt.contractAddress) {
    throw new Error("Deployment transaction reverted onchain.");
  }
  return {
    vaultAddress: normalizeLiveAddress(mod, receipt.contractAddress, "deployed contract address"),
    txHash,
    blockNumber: receipt.blockNumber?.toString() || "",
  };
}

export async function mintUsdcMock(walletAddress, amountHuman = "1000") {
  const { publicClient, walletClient, address, mod } = await getZamaSession(walletAddress);
  const raw = mod.parseUnits(String(amountHuman), 6);
  if (raw <= 0n) throw new Error("Enter a positive amount to mint.");
  const txHash = await walletClient.writeContract({
    address: OFFICIAL_USDC_MOCK,
    abi: ERC20_MINT_ABI,
    functionName: "mint",
    args: [address, raw],
  });
  const receipt = await publicClient.waitForTransactionReceipt({ hash: txHash });
  if (receipt.status !== "success") throw new Error("Mint transaction reverted.");
  return { txHash, amountFormatted: mod.formatUnits(raw, 6) };
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForOperatorActive(publicClient, holder, vaultAddr, maxTries = 6) {
  for (let i = 0; i < maxTries; i++) {
    const ok = await publicClient
      .readContract({
        address: OFFICIAL_CUSDC_MOCK,
        abi: CUSDC_READ_ABI,
        functionName: "isOperator",
        args: [holder, vaultAddr],
      })
      .catch(() => false);
    if (ok) return true;
    await sleep(1000);
  }
  return false;
}

async function waitForConfidentialHandleChange(publicClient, holder, prevHandle, maxTries = 5) {
  for (let i = 0; i < maxTries; i++) {
    const nextHandle = await publicClient
      .readContract({
        address: OFFICIAL_CUSDC_MOCK,
        abi: CUSDC_READ_ABI,
        functionName: "confidentialBalanceOf",
        args: [holder],
      })
      .catch(() => prevHandle);
    if (String(nextHandle || ZERO_HANDLE).toLowerCase() !== String(prevHandle || ZERO_HANDLE).toLowerCase()) {
      return String(nextHandle);
    }
    await sleep(900);
  }
  return String(prevHandle || ZERO_HANDLE);
}

export async function shieldUsdcToConfidential(walletAddress, amountHuman = "500") {
  const { sdk, publicClient, address, mod } = await getZamaSession(walletAddress);
  const raw = mod.parseUnits(String(amountHuman), 6);
  if (raw <= 0n) throw new Error("Enter a positive amount to shield.");
  const prevHandle = await publicClient
    .readContract({
      address: OFFICIAL_CUSDC_MOCK,
      abi: CUSDC_READ_ABI,
      functionName: "confidentialBalanceOf",
      args: [address],
    })
    .catch(() => ZERO_HANDLE);
  const wrapped = sdk.createWrappedToken(OFFICIAL_CUSDC_MOCK);
  const res = await wrapped.shield(raw);
  const txHash =
    typeof res === "string"
      ? res
      : res?.txHash || res?.wrapTxHash || res?.transactionHash || res?.hash || "";
  await waitForConfidentialHandleChange(publicClient, address, prevHandle, 5);
  return { txHash, amountFormatted: mod.formatUnits(raw, 6), result: res };
}

export async function unshieldConfidentialToUsdc(walletAddress, amountRaw, onStage) {
  const { sdk, publicClient, address, mod } = await getZamaSession(walletAddress);
  const raw = typeof amountRaw === "bigint" ? amountRaw : BigInt(String(amountRaw || "0"));
  if (raw <= 0n) {
    throw new Error("You have $0.00 cUSDCMock available to unwrap.");
  }
  const prevHandle = await publicClient
    .readContract({
      address: OFFICIAL_CUSDC_MOCK,
      abi: CUSDC_READ_ABI,
      functionName: "confidentialBalanceOf",
      args: [address],
    })
    .catch(() => ZERO_HANDLE);
  onStage?.("Step 1/2: Submitting confidential unwrap request...");
  const wrapped = sdk.createWrappedToken(OFFICIAL_CUSDC_MOCK);
  const res = await wrapped.unshield(raw, {
    onUnwrapSubmitted: () => {
      onStage?.("Step 1/2 confirmed. Waiting for Zama decryption proof...");
    },
    onFinalizing: () => {
      onStage?.("Step 2/2: Finalizing plain USDCMock release (approve wallet prompt)...");
    },
    onFinalizeSubmitted: () => {
      onStage?.("Confirming plain USDCMock release on BSC Testnet...");
    },
  });
  const txHash =
    typeof res === "string"
      ? res
      : res?.txHash || res?.finalizeTxHash || res?.transactionHash || res?.hash || "";
  await waitForConfidentialHandleChange(publicClient, address, prevHandle, 5);
  return {
    txHash,
    raw,
    amountFormatted: mod.formatUnits(raw, 6),
    result: res,
  };
}

export async function authorizeVaultOperator(walletAddress, vaultAddress, days = 30) {
  const { sdk, publicClient, address, mod } = await getZamaSession(walletAddress);
  const vaultAddr = normalizeLiveAddress(mod, vaultAddress, "SilentWillVault address");
  const until = Math.floor(Date.now() / 1000) + days * 86400;
  const wrapped = sdk.createWrappedToken(OFFICIAL_CUSDC_MOCK);
  const res = await wrapped.setOperator(vaultAddr, until);
  const txHash =
    typeof res === "string"
      ? res
      : res?.txHash || res?.wrapTxHash || res?.transactionHash || res?.hash || "";
  await waitForOperatorActive(publicClient, address, vaultAddr, 6);
  return { txHash, until };
}

export async function decryptMyCUsdcBalance(walletAddress) {
  const { sdk, address, mod } = await getZamaSession(walletAddress);
  const wrapped = sdk.createWrappedToken(OFFICIAL_CUSDC_MOCK);
  const raw = await wrapped.balanceOf(address);
  return {
    raw: BigInt(raw ?? 0n),
    formatted: mod.formatUnits(BigInt(raw ?? 0n), 6),
  };
}

export async function createEncryptedVault({
  walletAddress,
  vaultAddress,
  presetType = 0,
  beneficiaries,
  guardians = [],
  guardianThreshold = 0,
  unlockTime = 0,
  unlockDelaySeconds = 0,
  inactivityPeriod = 0,
  vetoWindow = 0,
  weightsBps,
  onStage,
}) {
  onStage?.("Initializing Zama FHE...", 0);
  const { sdk, publicClient, walletClient, address, mod } = await getZamaSession(walletAddress);
  const artifact = await loadVaultArtifact();
  const vaultAddr = normalizeLiveAddress(mod, vaultAddress, "SilentWillVault address");

  if (!Array.isArray(beneficiaries) || beneficiaries.length !== 4) {
    throw new Error("Exactly 4 beneficiary slot addresses are required.");
  }
  const cleanBens = beneficiaries.map((b, idx) =>
    normalizeLiveAddress(mod, b, `beneficiary address (Person ${idx + 1})`)
  );
  if (new Set(cleanBens.map((b) => b.toLowerCase())).size !== 4) {
    throw new Error("All 4 beneficiary slot addresses must be distinct.");
  }

  const cleanGuards = (guardians || [])
    .map((g) => String(g || "").trim())
    .filter(Boolean)
    .map((g, idx) => normalizeLiveAddress(mod, g, `guardian address (Guardian ${idx + 1})`));
  if (new Set(cleanGuards.map((g) => g.toLowerCase())).size !== cleanGuards.length) {
    throw new Error("Guardian addresses must be distinct.");
  }
  if (guardianThreshold > cleanGuards.length) {
    throw new Error("Guardian threshold cannot exceed the number of guardians.");
  }
  const cleanWeights = validateWeightsBps(weightsBps);

  let effectiveUnlockTime = Number(unlockTime || 0);
  if (Number(unlockDelaySeconds || 0) > 0) {
    let chainNow = Math.floor(Date.now() / 1000);
    try {
      const blk = await publicClient.getBlock();
      if (blk?.timestamp !== undefined) chainNow = Number(blk.timestamp);
    } catch {
      // Fallback to local clock if RPC getBlock temporarily fails
    }
    effectiveUnlockTime = chainNow + Number(unlockDelaySeconds);
  } else if (effectiveUnlockTime > 0) {
    try {
      const blk = await publicClient.getBlock();
      if (blk?.timestamp !== undefined) {
        effectiveUnlockTime = Math.max(effectiveUnlockTime, Number(blk.timestamp) + 15);
      }
    } catch {
      // Ignore clock check fallback
    }
  }

  onStage?.("Encrypting 4 slots locally in your browser...", 1);
  const { encryptedValues, inputProof } = await sdk.encrypt({
    contractAddress: vaultAddr,
    userAddress: address,
    values: cleanWeights.map((v) => ({ value: v, type: "euint16" })),
  });

  onStage?.("Waiting for wallet signature (createVault)...", 2);
  const txHash = await walletClient.writeContract({
    address: vaultAddr,
    abi: artifact.abi,
    functionName: "createVault",
    args: [
      Number(presetType),
      cleanBens,
      cleanGuards,
      Number(guardianThreshold),
      BigInt(effectiveUnlockTime),
      BigInt(inactivityPeriod),
      BigInt(vetoWindow),
      [encryptedValues[0], encryptedValues[1], encryptedValues[2], encryptedValues[3]],
      inputProof,
    ],
  });

  onStage?.("Confirming on BSC Testnet...", 3);
  const receipt = await publicClient.waitForTransactionReceipt({ hash: txHash });
  if (receipt.status !== "success") throw new Error("createVault transaction reverted.");

  let vaultId = null;
  for (const log of receipt.logs || []) {
    try {
      const decoded = mod.decodeEventLog({
        abi: artifact.abi,
        data: log.data,
        topics: log.topics,
      });
      if (decoded.eventName === "VaultCreated" && decoded.args?.vaultId !== undefined) {
        vaultId = decoded.args.vaultId.toString();
        break;
      }
    } catch {
      // Ignore non-matching logs
    }
  }
  if (!vaultId) {
    const nextId = await publicClient.readContract({
      address: vaultAddr,
      abi: artifact.abi,
      functionName: "nextVaultId",
    });
    vaultId = (BigInt(nextId) - 1n).toString();
  }

  return { vaultId, txHash, encryptedHandles: encryptedValues, unlockTime: effectiveUnlockTime };
}

export async function depositEncryptedToVault({
  walletAddress,
  vaultAddress,
  vaultId,
  amountHuman,
  onStage,
}) {
  onStage?.("Initializing Zama FHE...", 0);
  const { sdk, publicClient, walletClient, address, mod } = await getZamaSession(walletAddress);
  const artifact = await loadVaultArtifact();
  const vaultAddr = normalizeLiveAddress(mod, vaultAddress, "SilentWillVault address");
  const raw = mod.parseUnits(String(amountHuman), 6);
  if (raw <= 0n) throw new Error("Enter a positive cUSDCMock deposit amount.");

  const prevBalHandle = await publicClient
    .readContract({
      address: OFFICIAL_CUSDC_MOCK,
      abi: CUSDC_READ_ABI,
      functionName: "confidentialBalanceOf",
      args: [address],
    })
    .catch(() => ZERO_HANDLE);
  if (/^0x0+$/.test(String(prevBalHandle || ZERO_HANDLE))) {
    throw new Error(
      "Your wallet has $0.00 cUSDCMock. Click 'Mint & Wrap Free cUSDCMock' in Step 1 first so your safe never locks $0."
    );
  }

  let operatorTxHash = "";
  const isOp = await publicClient
    .readContract({
      address: OFFICIAL_CUSDC_MOCK,
      abi: CUSDC_READ_ABI,
      functionName: "isOperator",
      args: [address, vaultAddr],
    })
    .catch(() => false);
  if (!isOp) {
    onStage?.("Waiting for wallet signature (authorize vault operator)...", 2);
    const opRes = await authorizeVaultOperator(address, vaultAddr, 30);
    operatorTxHash = opRes.txHash || "";
  }

  onStage?.("Encrypting deposit amount locally with Zama FHE...", 1);
  const { encryptedValues, inputProof } = await sdk.encrypt({
    contractAddress: vaultAddr,
    userAddress: address,
    values: [{ value: raw, type: "euint64" }],
  });

  onStage?.("Waiting for wallet signature (encrypted deposit)...", 2);
  const txHash = await walletClient.writeContract({
    address: vaultAddr,
    abi: artifact.abi,
    functionName: "deposit",
    args: [BigInt(vaultId), encryptedValues[0], inputProof],
  });
  onStage?.("Confirming on BSC Testnet...", 3);
  const receipt = await publicClient.waitForTransactionReceipt({ hash: txHash });
  if (receipt.status !== "success") throw new Error("deposit transaction reverted.");
  await waitForConfidentialHandleChange(publicClient, address, prevBalHandle, 4);

  const principalHandle = await publicClient
    .readContract({
      address: vaultAddr,
      abi: artifact.abi,
      functionName: "getEncryptedPrincipal",
      args: [BigInt(vaultId)],
    })
    .catch(() => ZERO_HANDLE);

  return {
    txHash,
    operatorTxHash,
    encryptedHandle: encryptedValues[0],
    principalHandle: String(principalHandle || ZERO_HANDLE),
    amountFormatted: mod.formatUnits(raw, 6),
  };
}

export async function syncLiveTrust({
  walletAddress,
  vaultAddress,
  vaultId,
  weightsBps,
  onStage,
}) {
  onStage?.("Initializing Zama FHE...", 0);
  const { sdk, publicClient, walletClient, address, mod } = await getZamaSession(walletAddress);
  const artifact = await loadVaultArtifact();
  const vaultAddr = normalizeLiveAddress(mod, vaultAddress, "SilentWillVault address");
  const cleanWeights = validateWeightsBps(weightsBps);

  onStage?.("Encrypting 4 slots locally in your browser...", 1);
  const { encryptedValues, inputProof } = await sdk.encrypt({
    contractAddress: vaultAddr,
    userAddress: address,
    values: cleanWeights.map((v) => ({ value: v, type: "euint16" })),
  });

  onStage?.("Waiting for wallet signature (syncTrust)...", 2);
  const txHash = await walletClient.writeContract({
    address: vaultAddr,
    abi: artifact.abi,
    functionName: "syncTrust",
    args: [
      BigInt(vaultId),
      [encryptedValues[0], encryptedValues[1], encryptedValues[2], encryptedValues[3]],
      inputProof,
    ],
  });
  onStage?.("Confirming on BSC Testnet...", 3);
  const receipt = await publicClient.waitForTransactionReceipt({ hash: txHash });
  if (receipt.status !== "success") throw new Error("syncTrust transaction reverted.");
  return { txHash, encryptedHandles: encryptedValues };
}

export async function approveLiveTrigger({ walletAddress, vaultAddress, vaultId }) {
  const { publicClient, walletClient, mod } = await getZamaSession(walletAddress);
  const artifact = await loadVaultArtifact();
  const vaultAddr = normalizeLiveAddress(mod, vaultAddress, "SilentWillVault address");
  const txHash = await walletClient.writeContract({
    address: vaultAddr,
    abi: artifact.abi,
    functionName: "approveTrigger",
    args: [BigInt(vaultId)],
  });
  const receipt = await publicClient.waitForTransactionReceipt({ hash: txHash });
  if (receipt.status !== "success") throw new Error("approveTrigger transaction reverted.");
  return { txHash };
}

export async function activateLiveVault({ walletAddress, vaultAddress, vaultId }) {
  const { publicClient, walletClient, mod } = await getZamaSession(walletAddress);
  const artifact = await loadVaultArtifact();
  const vaultAddr = normalizeLiveAddress(mod, vaultAddress, "SilentWillVault address");
  const txHash = await walletClient.writeContract({
    address: vaultAddr,
    abi: artifact.abi,
    functionName: "activateVault",
    args: [BigInt(vaultId)],
  });
  const receipt = await publicClient.waitForTransactionReceipt({ hash: txHash });
  if (receipt.status !== "success") throw new Error("activateVault transaction reverted.");
  return { txHash };
}

export async function claimLiveShare({ walletAddress, vaultAddress, vaultId }) {
  const { publicClient, walletClient, address, mod } = await getZamaSession(walletAddress);
  const artifact = await loadVaultArtifact();
  const vaultAddr = normalizeLiveAddress(mod, vaultAddress, "SilentWillVault address");
  const prevBalHandle = await publicClient
    .readContract({
      address: OFFICIAL_CUSDC_MOCK,
      abi: CUSDC_READ_ABI,
      functionName: "confidentialBalanceOf",
      args: [address],
    })
    .catch(() => ZERO_HANDLE);
  const txHash = await walletClient.writeContract({
    address: vaultAddr,
    abi: artifact.abi,
    functionName: "claim",
    args: [BigInt(vaultId)],
  });
  const receipt = await publicClient.waitForTransactionReceipt({ hash: txHash });
  if (receipt.status !== "success") throw new Error("claim transaction reverted.");
  await waitForConfidentialHandleChange(publicClient, address, prevBalHandle, 5);
  return { txHash };
}

const STATE_NAMES = ["Active", "TriggerPending", "Activated", "Cancelled"];

export async function fetchLiveVaultState({ vaultAddress, vaultId, viewerAddress }) {
  const mod = await loadBundle();
  const artifact = await loadVaultArtifact();
  const publicClient = await getReadClient();
  const vaultAddr = normalizeLiveAddress(mod, vaultAddress, "SilentWillVault address");
  const viewerAddr = isValidLiveAddress(viewerAddress)
    ? normalizeLiveAddress(mod, viewerAddress, "viewer address")
    : "";
  const idBig = BigInt(vaultId);

  const [meta, principalHandle, w0, w1, w2, w3, claimed0, claimed1, claimed2, claimed3, slotInfo, latestBlock] =
    await Promise.all([
      publicClient.readContract({ address: vaultAddr, abi: artifact.abi, functionName: "getVaultMeta", args: [idBig] }),
      publicClient.readContract({ address: vaultAddr, abi: artifact.abi, functionName: "getEncryptedPrincipal", args: [idBig] }),
      publicClient.readContract({ address: vaultAddr, abi: artifact.abi, functionName: "getEncryptedWeight", args: [idBig, 0] }),
      publicClient.readContract({ address: vaultAddr, abi: artifact.abi, functionName: "getEncryptedWeight", args: [idBig, 1] }),
      publicClient.readContract({ address: vaultAddr, abi: artifact.abi, functionName: "getEncryptedWeight", args: [idBig, 2] }),
      publicClient.readContract({ address: vaultAddr, abi: artifact.abi, functionName: "getEncryptedWeight", args: [idBig, 3] }),
      publicClient.readContract({ address: vaultAddr, abi: artifact.abi, functionName: "hasSlotClaimed", args: [idBig, 0] }),
      publicClient.readContract({ address: vaultAddr, abi: artifact.abi, functionName: "hasSlotClaimed", args: [idBig, 1] }),
      publicClient.readContract({ address: vaultAddr, abi: artifact.abi, functionName: "hasSlotClaimed", args: [idBig, 2] }),
      publicClient.readContract({ address: vaultAddr, abi: artifact.abi, functionName: "hasSlotClaimed", args: [idBig, 3] }),
      viewerAddr
        ? publicClient.readContract({
            address: vaultAddr,
            abi: artifact.abi,
            functionName: "getSlotOf",
            args: [idBig, viewerAddr],
          })
        : Promise.resolve([false, 0]),
      publicClient.getBlock().catch(() => null),
    ]);

  const [isBeneficiary, mySlot] = slotInfo;
  let myShareHandle = ZERO_HANDLE;
  let myReceiptHandle = ZERO_HANDLE;
  if (isBeneficiary) {
    [myShareHandle, myReceiptHandle] = await Promise.all([
      publicClient.readContract({ address: vaultAddr, abi: artifact.abi, functionName: "getEncryptedShare", args: [idBig, Number(mySlot)] }),
      publicClient.readContract({ address: vaultAddr, abi: artifact.abi, functionName: "getClaimedReceipt", args: [idBig, Number(mySlot)] }),
    ]);
  }

  return {
    vaultId: idBig.toString(),
    vaultAddress: vaultAddr,
    chainNow: latestBlock?.timestamp !== undefined ? Number(latestBlock.timestamp) : Math.floor(Date.now() / 1000),
    grantor: meta[0],
    auditor: meta[1],
    presetType: Number(meta[2]),
    stateCode: Number(meta[3]),
    stateLabel: STATE_NAMES[Number(meta[3])] || "Unknown",
    createdAt: Number(meta[4]),
    lastHeartbeat: Number(meta[5]),
    unlockTime: Number(meta[6]),
    inactivityPeriod: Number(meta[7]),
    vetoWindow: Number(meta[8]),
    triggerInitiatedAt: Number(meta[9]),
    guardianThreshold: Number(meta[10]),
    guardianCount: Number(meta[11]),
    triggerApprovals: Number(meta[12]),
    triggerEpoch: Number(meta[13]),
    syncCount: Number(meta[14]),
    beneficiaries: meta[15],
    guardians: meta[16],
    claimed: [Boolean(claimed0), Boolean(claimed1), Boolean(claimed2), Boolean(claimed3)],
    principalHandle: String(principalHandle),
    weightHandles: [String(w0), String(w1), String(w2), String(w3)],
    viewerIsGrantor: Boolean(
      viewerAddr && meta[0].toLowerCase() === viewerAddr.toLowerCase()
    ),
    viewerIsBeneficiary: Boolean(isBeneficiary),
    viewerSlot: Number(mySlot),
    myShareHandle: String(myShareHandle),
    myReceiptHandle: String(myReceiptHandle),
  };
}

export async function scanMyLiveVaults({ vaultAddress, viewerAddress, maxScan = 200 }) {
  const mod = await loadBundle();
  const artifact = await loadVaultArtifact();
  const publicClient = await getReadClient();
  const vaultAddr = normalizeLiveAddress(mod, vaultAddress, "SilentWillVault address");
  const viewerAddr = normalizeLiveAddress(mod, viewerAddress, "viewer address");
  const viewerLower = viewerAddr.toLowerCase();

  const [nextIdRaw, latestBlock] = await Promise.all([
    publicClient.readContract({
      address: vaultAddr,
      abi: artifact.abi,
      functionName: "nextVaultId",
    }),
    publicClient.getBlock().catch(() => null),
  ]);

  const chainNow =
    latestBlock?.timestamp !== undefined ? Number(latestBlock.timestamp) : Math.floor(Date.now() / 1000);
  const totalVaults = Number(BigInt(nextIdRaw) - 1n);
  if (!Number.isFinite(totalVaults) || totalVaults <= 0) {
    return { totalVaults: 0, chainNow, matches: [], contractAddress: vaultAddr };
  }

  const limit = Math.max(1, Number(maxScan || 200));
  const startId = Math.max(1, totalVaults - limit + 1);
  const ids = [];
  for (let id = totalVaults; id >= startId; id--) ids.push(id);

  const readMetaWithRetry = async (id) => {
    try {
      const meta = await publicClient.readContract({
        address: vaultAddr,
        abi: artifact.abi,
        functionName: "getVaultMeta",
        args: [BigInt(id)],
      });
      return { id, meta };
    } catch {
      const meta = await publicClient.readContract({
        address: vaultAddr,
        abi: artifact.abi,
        functionName: "getVaultMeta",
        args: [BigInt(id)],
      });
      return { id, meta };
    }
  };

  const matches = [];
  const batchSize = 6;
  for (let i = 0; i < ids.length; i += batchSize) {
    const chunk = ids.slice(i, i + batchSize);
    const settled = await Promise.allSettled(chunk.map((id) => readMetaWithRetry(id)));

    const roleRows = [];
    for (const item of settled) {
      if (item.status !== "fulfilled") continue;
      const { id, meta } = item.value;
      const isOwner = meta[0].toLowerCase() === viewerLower;
      const slotIndex = meta[15].findIndex((a) => a.toLowerCase() === viewerLower);
      const isBeneficiary = slotIndex >= 0;
      const guardianCount = Number(meta[11]);
      const isGuardian = meta[16].slice(0, guardianCount).some((g) => g.toLowerCase() === viewerLower);
      if (!isOwner && !isBeneficiary && !isGuardian) continue;
      roleRows.push({ id, meta, isOwner, isBeneficiary, slotIndex, isGuardian });
    }

    const claimedResults = await Promise.allSettled(
      roleRows.map((row) =>
        row.isBeneficiary
          ? publicClient.readContract({
              address: vaultAddr,
              abi: artifact.abi,
              functionName: "hasSlotClaimed",
              args: [BigInt(row.id), row.slotIndex],
            })
          : Promise.resolve(false)
      )
    );

    roleRows.forEach((row, idx) => {
      const { id, meta, isOwner, isBeneficiary, slotIndex, isGuardian } = row;
      const claimed = claimedResults[idx]?.status === "fulfilled" ? Boolean(claimedResults[idx].value) : false;
      const stateCode = Number(meta[3]);
      const unlockTime = Number(meta[6]);
      const vetoWindow = Number(meta[8]);
      const triggerInitiatedAt = Number(meta[9]);
      const guardianThreshold = Number(meta[10]);
      const unlockReady =
        (stateCode === 0 && unlockTime > 0 && chainNow >= unlockTime) ||
        (stateCode === 1 && chainNow >= triggerInitiatedAt + vetoWindow);

      let statusText = stateCode === 2 ? "Unlocked" : "Locked (Encrypted)";
      let tone = "muted";
      let priority = 4;
      if (isBeneficiary && stateCode === 2 && !claimed) {
        statusText = "Ready to Claim";
        tone = "ready";
        priority = 1;
      } else if (unlockReady && (isBeneficiary || isOwner || isGuardian)) {
        statusText = "Ready to Unlock";
        tone = "ready";
        priority = 2;
      } else if (isGuardian && stateCode === 0 && guardianThreshold > 0) {
        statusText = "Guardian Vote Open";
        tone = "warn";
        priority = 3;
      } else if (isOwner && stateCode === 1) {
        statusText = "Veto Window Active";
        tone = "warn";
        priority = 3;
      } else if (isBeneficiary && claimed) {
        statusText = "Claimed";
        tone = "done";
        priority = 5;
      } else if (stateCode === 3) {
        statusText = "Cancelled";
        tone = "muted";
        priority = 6;
      }

      matches.push({
        vaultId: String(id),
        contractAddress: vaultAddr,
        grantor: meta[0],
        beneficiaries: Array.from(meta[15]),
        guardians: Array.from(meta[16]).slice(0, Number(meta[11])),
        stateCode,
        stateLabel: STATE_NAMES[stateCode] || "Unknown",
        isOwner,
        isBeneficiary,
        slotIndex,
        claimed,
        isGuardian,
        unlockReady,
        unlockTime,
        vetoWindow,
        triggerInitiatedAt,
        guardianThreshold,
        triggerApprovals: Number(meta[12]),
        chainNow,
        statusText,
        tone,
        priority,
      });
    });
  }

  matches.sort((a, b) => a.priority - b.priority || Number(b.vaultId) - Number(a.vaultId));
  return { totalVaults, chainNow, matches, contractAddress: vaultAddr };
}

export async function decryptLiveVaultState({ walletAddress, vaultAddress, vaultState }) {
  const { sdk, mod } = await getZamaSession(walletAddress);
  const vaultAddr = normalizeLiveAddress(mod, vaultAddress, "SilentWillVault address");

  const items = [];
  const metaMap = [];

  const pushIfAllowed = (label, handle, kind) => {
    if (!handle || handle === ZERO_HANDLE) return;
    if (metaMap.some((m) => m.handle.toLowerCase() === handle.toLowerCase())) return;
    items.push({ encryptedValue: handle, contractAddress: vaultAddr });
    metaMap.push({ label, handle, kind });
  };

  if (vaultState.viewerIsGrantor) {
    pushIfAllowed("Vault Principal (cUSDCMock)", vaultState.principalHandle, "usdc");
    vaultState.weightHandles.forEach((h, i) => {
      pushIfAllowed(`Slot ${i + 1} Split %`, h, "bps");
    });
  }

  const slotClaimed = Boolean(
    vaultState.viewerIsBeneficiary && vaultState.claimed?.[vaultState.viewerSlot]
  );

  if (vaultState.viewerIsBeneficiary) {
    const slotLabel = `Slot ${vaultState.viewerSlot + 1}`;
    if (vaultState.stateCode === 2) {
      pushIfAllowed(`${slotLabel} Final Share`, vaultState.myShareHandle, "usdc");
    }
    if (slotClaimed) {
      pushIfAllowed(`${slotLabel} Claimed Receipt`, vaultState.myReceiptHandle, "usdc");
    }
  }

  if (items.length === 0) {
    if (vaultState.viewerIsBeneficiary && slotClaimed) {
      return [
        {
          label: `Slot ${vaultState.viewerSlot + 1} Claimed Receipt`,
          handle: ZERO_HANDLE,
          raw: "0",
          display: "0.00 cUSDCMock (zero-masked claim)",
        },
      ];
    }
    if (vaultState.viewerIsBeneficiary && vaultState.stateCode === 2) {
      return [
        {
          label: `Slot ${vaultState.viewerSlot + 1} Final Share`,
          handle: ZERO_HANDLE,
          raw: "0",
          display: "0.00 cUSDCMock (safe unlocked with $0 deposited)",
        },
      ];
    }
    if (!vaultState.viewerIsGrantor && vaultState.viewerIsBeneficiary && vaultState.stateCode < 2) {
      throw new Error(
        "Your share stays encrypted until this safe unlocks. Nobody can peek at percentages or amounts beforehand."
      );
    }
    throw new Error("Your wallet is not authorized to decrypt private values on this vault.");
  }

  const clearMap = await sdk.decryption.decryptValues(items);

  return metaMap.map((entry) => {
    const raw =
      clearMap?.[entry.handle] ??
      clearMap?.[entry.handle.toLowerCase()] ??
      0n;
    const valBig = BigInt(raw);
    const display =
      entry.kind === "bps"
        ? `${(Number(valBig) / 100).toFixed(2)}% (${valBig} bps)`
        : `${mod.formatUnits(valBig, 6)} cUSDCMock`;
    return {
      label: entry.label,
      handle: entry.handle,
      raw: valBig.toString(),
      display,
    };
  });
}

export async function decryptClaimableShare({ walletAddress, vaultAddress, vaultId }) {
  const { sdk, mod } = await getZamaSession(walletAddress);
  const vaultAddr = normalizeLiveAddress(mod, vaultAddress, "SilentWillVault address");
  const vaultState = await fetchLiveVaultState({
    vaultAddress: vaultAddr,
    vaultId,
    viewerAddress: walletAddress,
  });

  if (!vaultState.viewerIsBeneficiary) {
    throw new Error("Your connected wallet is not a beneficiary on this vault.");
  }
  if (vaultState.stateCode !== 2) {
    throw new Error(
      "This safe is still locked. Claimable amounts stay encrypted until the safe unlocks."
    );
  }

  const claimed = Boolean(vaultState.claimed?.[vaultState.viewerSlot]);
  const handle = claimed
    ? vaultState.myReceiptHandle && vaultState.myReceiptHandle !== ZERO_HANDLE
      ? vaultState.myReceiptHandle
      : vaultState.myShareHandle
    : vaultState.myShareHandle;

  if (!handle || handle === ZERO_HANDLE) {
    return {
      raw: 0n,
      formatted: "0.00",
      handle: ZERO_HANDLE,
      stateCode: vaultState.stateCode,
      claimed,
      slotIndex: vaultState.viewerSlot,
      unfunded: !claimed,
    };
  }

  const clearMap = await sdk.decryption.decryptValues([
    { encryptedValue: handle, contractAddress: vaultAddr },
  ]);
  const rawVal = clearMap?.[handle] ?? clearMap?.[handle.toLowerCase()] ?? 0n;
  const valBig = BigInt(rawVal);
  return {
    raw: valBig,
    formatted: mod.formatUnits(valBig, 6),
    handle,
    stateCode: vaultState.stateCode,
    claimed,
    slotIndex: vaultState.viewerSlot,
    unfunded: false,
  };
}

export function isValidLiveAddress(addr) {
  const s = String(addr || "").trim();
  return /^0x[a-fA-F0-9]{40}$/.test(s) && !/^0x0{40}$/i.test(s);
}
