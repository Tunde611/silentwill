export {
  createPublicClient,
  createWalletClient,
  custom,
  http,
  encodeDeployData,
  encodeFunctionData,
  decodeEventLog,
  formatUnits,
  parseUnits,
  isAddress,
  getAddress,
  keccak256,
  toHex,
} from "viem";
export { bscTestnet as viemBscTestnet } from "viem/chains";
export {
  ZamaSDK,
  isEncryptedValueZero,
  memoryStorage,
  indexedDBStorage,
} from "@zama-fhe/sdk";
export { createConfig } from "@zama-fhe/sdk/viem";
export { web } from "@zama-fhe/sdk/web";
export { bscTestnet as zamaBscTestnet } from "@zama-fhe/sdk/chains";
