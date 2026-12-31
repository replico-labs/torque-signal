import { bscTestnet as bsc, foundry } from "viem/chains";
import { bscTestnet as bscFhe, anvil as localFhe } from "@zama-fhe/sdk/chains";
import type { Address } from "viem";

export const LOCAL = import.meta.env.VITE_NETWORK === "local";
export const RPC = import.meta.env.VITE_RPC_URL || (LOCAL ? "http://127.0.0.1:8545" : "https://bsc-testnet-rpc.publicnode.com");
export const chain = LOCAL ? foundry : bsc;
// @fhevm/forge's local stack signs under its own gateway id and addresses.
const localStack = {
  ...localFhe,
  gatewayChainId: 100733346448153,
  verifyingContractAddressInputVerification: "0x6189F6c0c3E40B4a3c72ec86262295D78d845297",
  verifyingContractAddressDecryption: "0xEaaA2FC6BC259dF015Aa7Dc8e59e0B67df622721",
} as const;
export const fheChain = { ...(LOCAL ? localStack : bscFhe), network: RPC };
/** The factory that opens predictions. */
export const PRECISION = (import.meta.env.VITE_PRECISION || "") as Address;
/** Chainlink price feeds on BNB Smart Chain testnet. Any other feed is shown as unknown. */
export const FEEDS: readonly { name: string; address: Address }[] = LOCAL ? [] : [
  { name: "BNB / USD", address: "0x2514895c72f50D8bd4B4F9b1110F0D6bD2c97526" },
  { name: "BTC / USD", address: "0x5741306c21795FdCBb9b265Ea0255F499DFe515C" },
];
export const EXPLORER = LOCAL ? null : "https://testnet.bscscan.com";
export const DECIMALS = 6;
