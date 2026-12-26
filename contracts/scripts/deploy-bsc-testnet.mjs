import fs from "node:fs";
import path from "node:path";
import { createPublicClient, createWalletClient, http } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { bscTestnet } from "viem/chains";

/**
 * Deploys SilentWillVault to BNB Smart Chain Testnet (Chain ID 97)
 * wired to Zama's official cUSDCMock ERC-7984 token.
 *
 * Usage:
 *   DEPLOYER_PRIVATE_KEY=0x... npm run deploy:bscTestnet
 */
const OFFICIAL_CUSDC_MOCK = "0xbD875FBC6048461f703691793049Da082CeF9e78";
const RPC_URL =
  process.env.BSC_TESTNET_RPC_URL || "https://data-seed-prebsc-1-s1.bnbchain.org:8545";

const pk = process.env.DEPLOYER_PRIVATE_KEY;
if (!pk || !pk.startsWith("0x")) {
  console.error("Set DEPLOYER_PRIVATE_KEY=0x... (funded with free BSC Testnet tBNB) first.");
  process.exit(1);
}

const artifactPath = path.resolve(
  "artifacts/contracts/SilentWillVault.sol/SilentWillVault.json"
);
if (!fs.existsSync(artifactPath)) {
  console.error("Missing compiled artifact. Run `npm run compile` first.");
  process.exit(1);
}

const artifact = JSON.parse(fs.readFileSync(artifactPath, "utf8"));
const account = privateKeyToAccount(pk);

const publicClient = createPublicClient({
  chain: bscTestnet,
  transport: http(RPC_URL),
});

const walletClient = createWalletClient({
  account,
  chain: bscTestnet,
  transport: http(RPC_URL),
});

const balance = await publicClient.getBalance({ address: account.address });
console.log(`Deployer: ${account.address} | Balance: ${balance} wei`);
if (balance === 0n) {
  console.error("Balance is 0 tBNB. Request free BSC Testnet tBNB before deploying.");
  process.exit(1);
}

const hash = await walletClient.deployContract({
  abi: artifact.abi,
  bytecode: artifact.bytecode,
  args: [OFFICIAL_CUSDC_MOCK],
});

console.log(`Broadcasted tx: https://testnet.bscscan.com/tx/${hash}`);
const receipt = await publicClient.waitForTransactionReceipt({ hash });
console.log(`SilentWillVault deployed at: ${receipt.contractAddress}`);
console.log(`Explorer: https://testnet.bscscan.com/address/${receipt.contractAddress}`);
console.log(
  `\nNext steps:\n` +
    `1. Verify on Sourcify (chainId 97): https://sourcify.dev/#/verifier\n` +
    `2. Update public/js/bsc-testnet.js DEFAULT_VAULT_ADDRESS & public/proof.json.\n` +
    `3. Redeploy web app to refresh live BSC Testnet transactions.`
);
