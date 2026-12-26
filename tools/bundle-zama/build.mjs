import fs from "node:fs";
import path from "node:path";
import esbuild from "esbuild";
import { createPublicClient, http, encodeFunctionData, parseAbi } from "viem";
import { bscTestnet as viemBscTestnet } from "viem/chains";
import { bscTestnet as zamaBscTestnet } from "@zama-fhe/sdk/chains";

const DIST_DIR = path.resolve("dist");
const WASM_DIR = path.join(DIST_DIR, "wasm");
fs.rmSync(DIST_DIR, { recursive: true, force: true });
fs.mkdirSync(DIST_DIR, { recursive: true });

// 1. Bundle @zama-fhe/sdk + viem for browsers (shim dead Node-only fallback imports inside @fhevm/sdk)
const nodeShimPlugin = {
  name: "browser-node-shims",
  setup(build) {
    build.onResolve({ filter: /^(node:)?(url|fs|path|module|worker_threads|perf_hooks|os|child_process)$/ }, (args) => ({
      path: args.path,
      namespace: "node-shim",
    }));
    build.onLoad({ filter: /.*/, namespace: "node-shim" }, (args) => {
      if (args.path === "node:url" || args.path === "url") {
        return {
          contents: `export const pathToFileURL = (p) => new URL(String(p), "https://localhost/"); export default { pathToFileURL };`,
          loader: "js",
        };
      }
      return {
        contents: `export default {};`,
        loader: "js",
      };
    });
  },
};

const result = await esbuild.build({
  entryPoints: ["entry.js"],
  bundle: true,
  format: "esm",
  platform: "browser",
  target: ["es2022"],
  conditions: ["browser", "module", "import"],
  minify: true,
  sourcemap: false,
  metafile: true,
  plugins: [nodeShimPlugin],
  outfile: path.join(DIST_DIR, "zama-sdk.bundle.mjs"),
  define: {
    "process.env.NODE_ENV": '"production"',
  },
  logLevel: "info",
});

const bundlePath = path.join(DIST_DIR, "zama-sdk.bundle.mjs");
const bundleBytes = fs.statSync(bundlePath).size;

// 2. Discover any WASM assets in node_modules for Zama/TFHE/TKMS
const wasmFiles = [];
function walkWasm(dir) {
  if (!fs.existsSync(dir)) return;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkWasm(full);
    } else if (entry.name.endsWith(".wasm")) {
      wasmFiles.push({ full, name: entry.name, size: fs.statSync(full).size });
    }
  }
}
for (const pkg of ["@zama-fhe", "@fhevm", "tfhe", "tkms", "node-tfhe", "node-tkms"]) {
  walkWasm(path.resolve("node_modules", pkg));
}
if (wasmFiles.length > 0) {
  fs.mkdirSync(WASM_DIR, { recursive: true });
  for (const wf of wasmFiles) {
    fs.copyFileSync(wf.full, path.join(WASM_DIR, wf.name));
  }
}

// 3. Serialize @zama-fhe/sdk/chains bscTestnet preset safely
function safeSerialize(val) {
  if (typeof val === "bigint") return val.toString();
  if (typeof val === "function") return undefined;
  if (Array.isArray(val)) return val.map(safeSerialize);
  if (val && typeof val === "object") {
    const out = {};
    for (const [k, v] of Object.entries(val)) {
      const sv = safeSerialize(v);
      if (sv !== undefined) out[k] = sv;
    }
    return out;
  }
  return val;
}

const preset = safeSerialize(zamaBscTestnet);

// Read @zama-fhe/sdk installed version
const sdkPkg = JSON.parse(fs.readFileSync("node_modules/@zama-fhe/sdk/package.json", "utf8"));

// 4. Probe live BSC Testnet USDCMock & cUSDCMock contracts
const RPC_URL = "https://data-seed-prebsc-1-s1.bnbchain.org:8545";
const USDC_MOCK = "0xF468c93b4F9c5Fc72698d0674B7C5c61ceD124DC";
const CUSDC_MOCK = "0xbD875FBC6048461f703691793049Da082CeF9e78";

const publicClient = createPublicClient({
  chain: viemBscTestnet,
  transport: http(RPC_URL, { timeout: 15_000 }),
});

const tokenProbe = {
  usdcMock: { address: USDC_MOCK },
  cUsdcMock: { address: CUSDC_MOCK },
  mintSelectorsFound: [],
  mintSimulations: {},
  verifiedMintSignature: null,
};

const erc20MetaAbi = parseAbi([
  "function name() view returns (string)",
  "function symbol() view returns (string)",
  "function decimals() view returns (uint8)",
]);

try {
  const [name, symbol, decimals, code] = await Promise.all([
    publicClient.readContract({ address: USDC_MOCK, abi: erc20MetaAbi, functionName: "name" }).catch((e) => `ERR:${e.shortMessage || e.message}`),
    publicClient.readContract({ address: USDC_MOCK, abi: erc20MetaAbi, functionName: "symbol" }).catch((e) => `ERR:${e.shortMessage || e.message}`),
    publicClient.readContract({ address: USDC_MOCK, abi: erc20MetaAbi, functionName: "decimals" }).catch((e) => `ERR:${e.shortMessage || e.message}`),
    publicClient.getCode({ address: USDC_MOCK }),
  ]);
  tokenProbe.usdcMock = { address: USDC_MOCK, name, symbol, decimals, codeBytes: code ? (code.length - 2) / 2 : 0 };

  const codeLower = (code || "").toLowerCase();
  const candidates = [
    {
      sig: "mint(address,uint256)",
      selector: "40c10f19",
      abi: parseAbi(["function mint(address to, uint256 amount)"]),
      args: ["0x000000000000000000000000000000000000dEaD", 1_000_000n],
    },
    {
      sig: "mint(uint256)",
      selector: "a0712d68",
      abi: parseAbi(["function mint(uint256 amount)"]),
      args: [1_000_000n],
    },
    {
      sig: "mintTo(address,uint256)",
      selector: "449a52f8",
      abi: parseAbi(["function mintTo(address to, uint256 amount)"]),
      args: ["0x000000000000000000000000000000000000dEaD", 1_000_000n],
    },
    {
      sig: "faucet()",
      selector: "de5f72fd",
      abi: parseAbi(["function faucet()"]),
      args: [],
    },
  ];

  for (const c of candidates) {
    const present = codeLower.includes(c.selector);
    if (present) tokenProbe.mintSelectorsFound.push(`${c.sig} (0x${c.selector})`);
    try {
      const data = encodeFunctionData({ abi: c.abi, functionName: c.sig.split("(")[0], args: c.args });
      await publicClient.call({
        account: "0x000000000000000000000000000000000000dEaD",
        to: USDC_MOCK,
        data,
      });
      tokenProbe.mintSimulations[c.sig] = { present, ethCall: "OK" };
      if (!tokenProbe.verifiedMintSignature) tokenProbe.verifiedMintSignature = c.sig;
    } catch (e) {
      tokenProbe.mintSimulations[c.sig] = { present, ethCall: e.shortMessage || e.message };
    }
  }

  const [cName, cSym, cDec, underlying] = await Promise.all([
    publicClient.readContract({ address: CUSDC_MOCK, abi: erc20MetaAbi, functionName: "name" }).catch((e) => `ERR:${e.shortMessage || e.message}`),
    publicClient.readContract({ address: CUSDC_MOCK, abi: erc20MetaAbi, functionName: "symbol" }).catch((e) => `ERR:${e.shortMessage || e.message}`),
    publicClient.readContract({ address: CUSDC_MOCK, abi: erc20MetaAbi, functionName: "decimals" }).catch((e) => `ERR:${e.shortMessage || e.message}`),
    publicClient.readContract({
      address: CUSDC_MOCK,
      abi: parseAbi(["function underlying() view returns (address)"]),
      functionName: "underlying",
    }).catch((e) => `ERR:${e.shortMessage || e.message}`),
  ]);
  tokenProbe.cUsdcMock = { address: CUSDC_MOCK, name: cName, symbol: cSym, decimals: cDec, underlying };
} catch (err) {
  tokenProbe.probeError = err?.message || String(err);
}

// Check if bundle embeds base64 wasm or references external URLs
const bundleStr = fs.readFileSync(bundlePath, "utf8");
const urlMatches = [...new Set(bundleStr.match(/https:\/\/[a-zA-Z0-9._~:/?#[\]@!$&'()*+,;=-]+/g) || [])]
  .filter((u) => u.includes("zama") || u.includes("rpc") || u.includes("sepolia") || u.includes("bsc") || u.includes("bnb") || u.includes("cdn") || u.includes("unpkg") || u.includes("jsdelivr") || u.includes("drpc") || u.includes("publicnode") || u.includes("ankr") || u.includes("llamarpc"))
  .slice(0, 60);

const info = {
  sdkVersion: sdkPkg.version,
  bundleBytes,
  bundleMB: Number((bundleBytes / (1024 * 1024)).toFixed(2)),
  wasmFiles: wasmFiles.map((w) => ({ name: w.name, bytes: w.size, mb: Number((w.size / (1024 * 1024)).toFixed(2)) })),
  hasEmbeddedWasmBase64: bundleStr.includes("AGFzbQE"),
  preset,
  tokenProbe,
  interestingUrlsInBundle: urlMatches,
  outputs: Object.keys(result.metafile.outputs),
};

fs.writeFileSync(path.join(DIST_DIR, "zama-preset-info.json"), JSON.stringify(info, null, 2));
console.log(JSON.stringify(info, null, 2));
