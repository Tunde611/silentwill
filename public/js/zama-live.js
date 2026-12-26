// Lazy-loaded real Zama FHEVM (@zama-fhe/sdk 3.10.0) & viem integration
// for live BNB Smart Chain Testnet (Chain ID 97) operations.
// Zero wallet addresses are ever stored in URLs, cookies, or localStorage.

export const OFFICIAL_USDC_MOCK = "0xF468c93b4F9c5Fc72698d0674B7C5c61ceD124DC";
export const OFFICIAL_CUSDC_MOCK = "0xbD875FBC6048461f703691793049Da082CeF9e78";
export const BSC_TESTNET_RPC = "https://data-seed-prebsc-1-s1.bnbchain.org:8545";
export const BSC_TESTNET_EXPLORER = "https://testnet.bscscan.com";
export const ZERO_HANDLE = "0x" + "0".repeat(64);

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
    bundlePromise = import("/vendor/zama-sdk.bundle.mjs");
  }
  return bundlePromise;
}

export async function loadVaultArtifact() {
  if (!artifactPromise) {
    artifactPromise = fetch("/abi/SilentWillVault.artifact.json").then(async (res) => {
      if (!res.ok) throw new Error(`Could not load SilentWillVault artifact (HTTP ${res.status})`);
      const data = await res.json();
      if (!data?.abi || !data?.bytecode || !data.bytecode.startsWith("0x60")) {
        throw new Error("Compiled SilentWillVault artifact is missing valid bytecode.");
      }
      return data;
    });
  }
  return artifactPromise;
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
  if (/UnauthorizedOperator/i.test(msg)) {
    return "Authorize your vault first by clicking '3. Authorize Vault Operator (setOperator)'.";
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
  return msg.length > 220 ? msg.slice(0, 220) + "…" : msg;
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
  if (!mod.isAddress(walletAddress)) {
    throw new Error("Invalid connected wallet address.");
  }
  const account = mod.getAddress(walletAddress);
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
  const account = mod.getAddress(walletAddress);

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
    vaultAddress && mod.isAddress(vaultAddress)
      ? publicClient
          .readContract({
            address: OFFICIAL_CUSDC_MOCK,
            abi: CUSDC_READ_ABI,
            functionName: "isOperator",
            args: [account, mod.getAddress(vaultAddress)],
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
    args: [mod.getAddress(OFFICIAL_CUSDC_MOCK)],
  });
  const receipt = await publicClient.waitForTransactionReceipt({ hash: txHash });
  if (receipt.status !== "success" || !receipt.contractAddress) {
    throw new Error("Deployment transaction reverted onchain.");
  }
  return {
    vaultAddress: mod.getAddress(receipt.contractAddress),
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

export async function shieldUsdcToConfidential(walletAddress, amountHuman = "500") {
  const { sdk, mod } = await getZamaSession(walletAddress);
  const raw = mod.parseUnits(String(amountHuman), 6);
  if (raw <= 0n) throw new Error("Enter a positive amount to shield.");
  const wrapped = sdk.createWrappedToken(OFFICIAL_CUSDC_MOCK);
  const res = await wrapped.shield(raw);
  const txHash = typeof res === "string" ? res : res?.transactionHash || res?.hash || res?.wrapTxHash || "";
  return { txHash, amountFormatted: mod.formatUnits(raw, 6), result: res };
}

export async function authorizeVaultOperator(walletAddress, vaultAddress, days = 30) {
  const { sdk, mod } = await getZamaSession(walletAddress);
  if (!mod.isAddress(vaultAddress)) throw new Error("Deploy or attach a valid SilentWillVault address first.");
  const until = Math.floor(Date.now() / 1000) + days * 86400;
  const wrapped = sdk.createWrappedToken(OFFICIAL_CUSDC_MOCK);
  const res = await wrapped.setOperator(mod.getAddress(vaultAddress), until);
  const txHash = typeof res === "string" ? res : res?.transactionHash || res?.hash || "";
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
  inactivityPeriod = 0,
  vetoWindow = 0,
  weightsBps,
  onStage,
}) {
  const { sdk, publicClient, walletClient, address, mod } = await getZamaSession(walletAddress);
  const artifact = await loadVaultArtifact();
  if (!mod.isAddress(vaultAddress)) throw new Error("Deploy or attach a valid SilentWillVault address first.");
  const vaultAddr = mod.getAddress(vaultAddress);

  if (!Array.isArray(beneficiaries) || beneficiaries.length !== 4) {
    throw new Error("Exactly 4 beneficiary slot addresses are required.");
  }
  const cleanBens = beneficiaries.map((b) => {
    if (!mod.isAddress(String(b || "").trim())) {
      throw new Error(`Invalid beneficiary address: ${b}`);
    }
    return mod.getAddress(String(b).trim());
  });
  if (new Set(cleanBens.map((b) => b.toLowerCase())).size !== 4) {
    throw new Error("All 4 beneficiary slot addresses must be distinct.");
  }

  const cleanGuards = (guardians || [])
    .map((g) => String(g || "").trim())
    .filter(Boolean)
    .map((g) => {
      if (!mod.isAddress(g)) throw new Error(`Invalid guardian address: ${g}`);
      return mod.getAddress(g);
    });
  if (new Set(cleanGuards.map((g) => g.toLowerCase())).size !== cleanGuards.length) {
    throw new Error("Guardian addresses must be distinct.");
  }
  if (!Array.isArray(weightsBps) || weightsBps.length !== 4) {
    throw new Error("Exactly 4 split weights are required.");
  }

  onStage?.("Downloading Zama key & encrypting 4 secret splits in your browser…");
  const { encryptedValues, inputProof } = await sdk.encrypt({
    contractAddress: vaultAddr,
    userAddress: address,
    values: weightsBps.map((v) => ({ value: Number(v), type: "euint16" })),
  });

  onStage?.("Confirm createVault transaction in your wallet…");
  const txHash = await walletClient.writeContract({
    address: vaultAddr,
    abi: artifact.abi,
    functionName: "createVault",
    args: [
      Number(presetType),
      cleanBens,
      cleanGuards,
      Number(guardianThreshold),
      BigInt(unlockTime),
      BigInt(inactivityPeriod),
      BigInt(vetoWindow),
      [encryptedValues[0], encryptedValues[1], encryptedValues[2], encryptedValues[3]],
      inputProof,
    ],
  });

  onStage?.("Waiting for BSC Testnet confirmation…");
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

  return { vaultId, txHash, encryptedHandles: encryptedValues };
}

export async function depositEncryptedToVault({
  walletAddress,
  vaultAddress,
  vaultId,
  amountHuman,
  onStage,
}) {
  const { sdk, publicClient, walletClient, address, mod } = await getZamaSession(walletAddress);
  const artifact = await loadVaultArtifact();
  const vaultAddr = mod.getAddress(vaultAddress);
  const raw = mod.parseUnits(String(amountHuman), 6);
  if (raw <= 0n) throw new Error("Enter a positive cUSDCMock deposit amount.");

  onStage?.("Encrypting deposit amount locally with Zama FHE…");
  const { encryptedValues, inputProof } = await sdk.encrypt({
    contractAddress: vaultAddr,
    userAddress: address,
    values: [{ value: raw, type: "euint64" }],
  });

  onStage?.("Confirm encrypted deposit in your wallet…");
  const txHash = await walletClient.writeContract({
    address: vaultAddr,
    abi: artifact.abi,
    functionName: "deposit",
    args: [BigInt(vaultId), encryptedValues[0], inputProof],
  });
  onStage?.("Waiting for BSC Testnet confirmation…");
  const receipt = await publicClient.waitForTransactionReceipt({ hash: txHash });
  if (receipt.status !== "success") throw new Error("deposit transaction reverted.");
  return { txHash, encryptedHandle: encryptedValues[0], amountFormatted: mod.formatUnits(raw, 6) };
}

export async function syncLiveTrust({
  walletAddress,
  vaultAddress,
  vaultId,
  weightsBps,
  onStage,
}) {
  const { sdk, publicClient, walletClient, address, mod } = await getZamaSession(walletAddress);
  const artifact = await loadVaultArtifact();
  const vaultAddr = mod.getAddress(vaultAddress);

  onStage?.("Re-encrypting all 4 secret splits in your browser…");
  const { encryptedValues, inputProof } = await sdk.encrypt({
    contractAddress: vaultAddr,
    userAddress: address,
    values: weightsBps.map((v) => ({ value: Number(v), type: "euint16" })),
  });

  onStage?.("Confirm unified syncTrust() in your wallet…");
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
  onStage?.("Waiting for BSC Testnet confirmation…");
  const receipt = await publicClient.waitForTransactionReceipt({ hash: txHash });
  if (receipt.status !== "success") throw new Error("syncTrust transaction reverted.");
  return { txHash, encryptedHandles: encryptedValues };
}

export async function approveLiveTrigger({ walletAddress, vaultAddress, vaultId }) {
  const { publicClient, walletClient, mod } = await getZamaSession(walletAddress);
  const artifact = await loadVaultArtifact();
  const txHash = await walletClient.writeContract({
    address: mod.getAddress(vaultAddress),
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
  const txHash = await walletClient.writeContract({
    address: mod.getAddress(vaultAddress),
    abi: artifact.abi,
    functionName: "activateVault",
    args: [BigInt(vaultId)],
  });
  const receipt = await publicClient.waitForTransactionReceipt({ hash: txHash });
  if (receipt.status !== "success") throw new Error("activateVault transaction reverted.");
  return { txHash };
}

export async function claimLiveShare({ walletAddress, vaultAddress, vaultId }) {
  const { publicClient, walletClient, mod } = await getZamaSession(walletAddress);
  const artifact = await loadVaultArtifact();
  const txHash = await walletClient.writeContract({
    address: mod.getAddress(vaultAddress),
    abi: artifact.abi,
    functionName: "claim",
    args: [BigInt(vaultId)],
  });
  const receipt = await publicClient.waitForTransactionReceipt({ hash: txHash });
  if (receipt.status !== "success") throw new Error("claim transaction reverted.");
  return { txHash };
}

const STATE_NAMES = ["Active", "TriggerPending", "Activated", "Cancelled"];

export async function fetchLiveVaultState({ vaultAddress, vaultId, viewerAddress }) {
  const mod = await loadBundle();
  const artifact = await loadVaultArtifact();
  const publicClient = await getReadClient();
  const vaultAddr = mod.getAddress(vaultAddress);
  const idBig = BigInt(vaultId);

  const [meta, principalHandle, w0, w1, w2, w3, claimed0, claimed1, claimed2, claimed3, slotInfo] =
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
      viewerAddress && mod.isAddress(viewerAddress)
        ? publicClient.readContract({
            address: vaultAddr,
            abi: artifact.abi,
            functionName: "getSlotOf",
            args: [idBig, mod.getAddress(viewerAddress)],
          })
        : Promise.resolve([false, 0]),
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
      viewerAddress && meta[0].toLowerCase() === viewerAddress.toLowerCase()
    ),
    viewerIsBeneficiary: Boolean(isBeneficiary),
    viewerSlot: Number(mySlot),
    myShareHandle: String(myShareHandle),
    myReceiptHandle: String(myReceiptHandle),
  };
}

export async function decryptLiveVaultState({ walletAddress, vaultAddress, vaultState }) {
  const { sdk, mod } = await getZamaSession(walletAddress);
  const vaultAddr = mod.getAddress(vaultAddress);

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

  if (vaultState.viewerIsBeneficiary) {
    const slotLabel = `Slot ${vaultState.viewerSlot + 1}`;
    if (vaultState.stateCode === 2) {
      pushIfAllowed(`${slotLabel} Final Share`, vaultState.myShareHandle, "usdc");
    }
    if (vaultState.claimed[vaultState.viewerSlot]) {
      pushIfAllowed(`${slotLabel} Claimed Receipt`, vaultState.myReceiptHandle, "usdc");
    }
  }

  if (items.length === 0) {
    throw new Error(
      "No ACL-authorized encrypted values are available for this wallet yet. Switch to the vault grantor or a beneficiary slot."
    );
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

export function isValidLiveAddress(addr) {
  return /^0x[a-fA-F0-9]{40}$/.test(String(addr || "").trim());
}
