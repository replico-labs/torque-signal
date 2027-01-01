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
/** Where anyone can propose or challenge an answer. Without it, only named wallets answer. */
export const ORACLE = (import.meta.env.VITE_ORACLE || "") as Address;
/** Factories and oracles from before, so that what was played there can still be settled. */
const list = (v?: string) => (v ? v.split(",") : []) as Address[];
export const PRECISIONS = [PRECISION, ...list(import.meta.env.VITE_PRECISION_BEFORE)];
export const ORACLES = [ORACLE, ...list(import.meta.env.VITE_ORACLE_BEFORE)].filter(Boolean);
/** Chainlink price feeds on BNB Smart Chain testnet. Any other feed is shown as unknown. */
export const FEEDS: readonly { name: string; address: Address; decimals: number }[] = LOCAL ? [] : [
  { name: "BNB / USD", address: "0x2514895c72f50D8bd4B4F9b1110F0D6bD2c97526", decimals: 2 },
  { name: "BTC / USD", address: "0x5741306c21795FdCBb9b265Ea0255F499DFe515C", decimals: 0 },
  { name: "ETH / USD", address: "0x143db3CEEfbdfe5631aDD3E50f7614B6ba708BA7", decimals: 2 },
  { name: "XRP / USD", address: "0x4046332373C24Aed1dC8bAd489A04E187833B28d", decimals: 4 },
  { name: "DOGE / USD", address: "0x963D5e7f285Cc84ed566C486c3c1bC911291be38", decimals: 5 },
  { name: "ADA / USD", address: "0x5e66a1775BbC249b5D51C13d29245522582E671C", decimals: 4 },
  { name: "LINK / USD", address: "0x1B329402Cb1825C6F30A0d92aB9E2862BE47333f", decimals: 3 },
  { name: "LTC / USD", address: "0x9Dcf949BCA2F4A8a62350E0065d18902eE87Dca3", decimals: 2 },
  { name: "DOT / USD", address: "0xEA8731FD0685DB8AeAde9EcAE90C4fdf1d8164ed", decimals: 4 },
  { name: "CAKE / USD", address: "0x81faeDDfeBc2F8Ac524327d70Cf913001732224C", decimals: 4 },
];
export const EXPLORER = LOCAL ? null : "https://testnet.bscscan.com";
export const DECIMALS = 6;
