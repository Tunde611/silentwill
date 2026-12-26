// Zero-dependency EIP-1193 wallet & BNB Smart Chain Testnet (Chain ID 97) RPC module.

export const BSC_TESTNET = {
  chainIdHex: "0x61",
  chainIdDec: 97,
  chainName: "BNB Smart Chain Testnet",
  nativeCurrency: { name: "tBNB", symbol: "tBNB", decimals: 18 },
  rpcUrls: ["https://data-seed-prebsc-1-s1.bnbchain.org:8545"],
  blockExplorerUrls: ["https://testnet.bscscan.com"],
};

export const ZAMA_BSC_TESTNET = [
  {
    key: "usdcMock",
    label: "USDCMock (6-dec ERC-20)",
    address: "0xF468c93b4F9c5Fc72698d0674B7C5c61ceD124DC",
  },
  {
    key: "cUsdcMock",
    label: "cUSDCMock (ERC-7984)",
    address: "0xbD875FBC6048461f703691793049Da082CeF9e78",
  },
  {
    key: "wrappersRegistry",
    label: "Wrappers Registry",
    address: "0x84c5B9669b1BA109D31096c64AFEF1473Ac4Db43",
  },
];

export function hasInjectedWallet() {
  return typeof window !== "undefined" && Boolean(window.ethereum);
}

export async function connectWallet() {
  if (!hasInjectedWallet()) {
    throw new Error(
      "No browser wallet detected. On desktop install MetaMask or Rabby; on mobile open this site inside MetaMask or Rabby's in-app browser."
    );
  }
  const accounts = await window.ethereum.request({ method: "eth_requestAccounts" });
  const chainIdHex = await window.ethereum.request({ method: "eth_chainId" });
  const address = accounts?.[0] || "";
  if (!address) throw new Error("Wallet returned no account.");
  const balanceHex = await window.ethereum.request({
    method: "eth_getBalance",
    params: [address, "latest"],
  });
  return {
    address,
    chainIdDec: Number.parseInt(chainIdHex, 16),
    balanceWei: BigInt(balanceHex || "0x0"),
  };
}

export async function switchToBscTestnet() {
  if (!hasInjectedWallet()) throw new Error("No wallet detected.");
  try {
    await window.ethereum.request({
      method: "wallet_switchEthereumChain",
      params: [{ chainId: BSC_TESTNET.chainIdHex }],
    });
  } catch (err) {
    if (err && err.code === 4902) {
      await window.ethereum.request({
        method: "wallet_addEthereumChain",
        params: [
          {
            chainId: BSC_TESTNET.chainIdHex,
            chainName: BSC_TESTNET.chainName,
            nativeCurrency: BSC_TESTNET.nativeCurrency,
            rpcUrls: BSC_TESTNET.rpcUrls,
            blockExplorerUrls: BSC_TESTNET.blockExplorerUrls,
          },
        ],
      });
    } else {
      throw err;
    }
  }
}

export function formatTbnb(weiBigInt) {
  const whole = weiBigInt / 10n ** 18n;
  const rem = ((weiBigInt % 10n ** 18n) / 10n ** 14n).toString().padStart(4, "0");
  return `${whole}.${rem} tBNB`;
}

export async function rpcGetCode(address) {
  if (!isValidAddress(address)) {
    throw new Error("Invalid contract address.");
  }
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetch(BSC_TESTNET.rpcUrls[0], {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: controller.signal,
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "eth_getCode",
        params: [address.trim(), "latest"],
      }),
    });
    if (!res.ok) throw new Error(`RPC HTTP ${res.status}`);
    const data = await res.json();
    if (data.error) throw new Error(data.error.message || "RPC error");
    return data.result || "0x";
  } catch (err) {
    if (err?.name === "AbortError") {
      throw new Error("BSC Testnet RPC timed out after 8s.");
    }
    throw err;
  } finally {
    clearTimeout(timeoutId);
  }
}

export function isValidAddress(addr) {
  const s = String(addr || "").trim();
  return /^0x[a-fA-F0-9]{40}$/.test(s) && !/^0x0{40}$/i.test(s);
}
