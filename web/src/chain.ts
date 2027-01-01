import {
  createPublicClient, createWalletClient, custom, formatUnits, http, parseAbi, parseUnits,
  BaseError, ContractFunctionRevertedError,
  type Abi, type Address, type EIP1193Provider, type Hex, type WalletClient,
} from "viem";
import { ZamaSDK } from "@zama-fhe/sdk";
import { createConfig } from "@zama-fhe/sdk/viem";
import { chain, DECIMALS, fheChain, LOCAL, RPC } from "./config";

export const client = createPublicClient({ chain, transport: http(RPC, { batch: true }), batch: LOCAL ? undefined : { multicall: { batchSize: 8192 } }, pollingInterval: 1000 });

export const erc20Abi = parseAbi([
  "function balanceOf(address) view returns (uint256)",
  "function allowance(address,address) view returns (uint256)",
  "function approve(address,uint256) returns (bool)",
  "function mint(address,uint256)",
]);
export const cTokenAbi = parseAbi([
  "function underlying() view returns (address)",
  "function rate() view returns (uint256)",
  "function confidentialBalanceOf(address) view returns (bytes32)",
  "function isOperator(address,address) view returns (bool)",
  "function setOperator(address,uint48)",
  "function wrap(address,uint256)",
]);

declare global {
  interface Window { ethereum?: EIP1193Provider }
}

export interface Session { account: Address; wallet: WalletClient; sdk: ZamaSDK }

const LEFT = "torque-signal-disconnected";

async function relayer() {
  if (LOCAL) return (await import("@zama-fhe/sdk/cleartext")).cleartext();
  return (await import("@zama-fhe/sdk/web")).web();
}

export async function connect(silent = false): Promise<Session | null> {
  const eth = window.ethereum;
  if (!eth) {
    if (silent) return null;
    throw new Error("No wallet found. Install MetaMask or another browser wallet, then reload.");
  }
  if (silent && localStorage.getItem(LEFT)) return null;
  const accounts = (await eth.request({ method: silent ? "eth_accounts" : "eth_requestAccounts" })) as Address[];
  if (!accounts[0]) return null;
  const wallet = createWalletClient({ account: accounts[0], chain, transport: custom(eth) });
  if ((await wallet.getChainId()) !== chain.id) {
    if (silent) return null;
    try {
      await wallet.switchChain({ id: chain.id });
    } catch {
      await wallet.addChain({ chain });
      await wallet.switchChain({ id: chain.id });
    }
  }
  const sdk = new ZamaSDK(
    createConfig({
      chains: [fheChain],
      publicClient: client,
      walletClient: wallet,
      ethereum: eth,
      relayers: { [fheChain.id]: await relayer() } as never,
    }),
  );
  localStorage.removeItem(LEFT);
  return { account: accounts[0], wallet, sdk };
}

/** Forgets the signed decryption permits and asks the wallet to forget this site. */
export async function disconnect(s: Session) {
  // Wallets that can't revoke would reconnect on the next visit, so remember it here.
  localStorage.setItem(LEFT, "1");
  await s.sdk.permits.clear().catch(() => {});
  await window.ethereum?.request({ method: "wallet_revokePermissions", params: [{ eth_accounts: {} }] } as never).catch(() => {});
}

/** Simulates first, so a refusal is explained before the wallet opens. */
export async function send(s: Session, address: Address, abi: Abi | readonly unknown[], functionName: string, args: readonly unknown[] = []): Promise<Hex> {
  const call = { account: s.account, address, abi: abi as Abi, functionName, args } as never;
  const { request } = await client.simulateContract(call);
  // Headroom: others using the same market in the same block shift the cost a little.
  const gas = ((await client.estimateContractGas(call)) * 13n) / 10n;
  const hash = await s.wallet.writeContract({ ...(request as object), gas } as never);
  const receipt = await client.waitForTransactionReceipt({ hash });
  if (receipt.status !== "success") throw new Error("The transaction failed on-chain.");
  return hash;
}

const REASONS: Record<string, string> = {
  WrongPhase: "This step isn't available at the market's current stage. Reload to see where it is.",
  WrongStatus: "Someone has already done this step. Reload to see where it is.",
  NotDue: "It's too early for this step.",
  WindowOver: "The time to challenge this answer has passed.",
  WindowOpen: "People can still challenge this answer. Try again once that time is over.",
  TooLateToPropose: "It's too close to the deadline for a new answer. Everyone will be refunded instead.",
  SameNumber: "That's the number already proposed. A challenge needs a different one.",
  OutOfRange: "That number is too large for this market.",
  OnlyCouncil: "Only council members who aren't part of this dispute can vote.",
  HasPlayed: "This wallet played, so it can't decide the answer.",
  NothingToClaim: "There's nothing left for you to claim here.",
  BadConfig: "Some of these settings aren't allowed. Check the dates and amounts.",
  CannotPlay: "This wallet gives the answer, so it can't play here.",
  TooEarly: "It's too early for this step.",
  TooLate: "The deadline for an answer has passed. Everyone can be refunded instead.",
  OnlyResolver: "Only the wallet named for this market can post the answer.",
  BadRound: "That isn't the first price after the agreed time. Reload and try again.",
  BadAnswer: "That answer isn't one this market can take.",
  Full: "This market has as many players or trades as it can take.",
  NotTrading: "Trading is only open between the close of predictions and the time the answer is taken.",
  NotListed: "That prediction isn't for sale any more.",
  NotYours: "That belongs to another wallet.",
  OfferGone: "That offer has run out, been taken back or already been tried.",
};

export function explain(e: unknown): string {
  if (e instanceof BaseError) {
    const revert = e.walk((x) => x instanceof ContractFunctionRevertedError) as ContractFunctionRevertedError | null;
    const name = revert?.data?.errorName;
    if (name && REASONS[name]) return REASONS[name];
    if (/rejected|denied/i.test(e.message)) return "You cancelled the request in your wallet.";
    if (/insufficient funds/i.test(e.message)) return "Your wallet needs a little test BNB to pay for gas.";
    return e.shortMessage;
  }
  // Wallets reject with plain objects ({ code, message }), not Errors.
  const { code, message } = (typeof e === "object" && e ? e : { message: e }) as { code?: unknown; message?: unknown };
  if (code === -32002) return "Your wallet already has a request waiting. Open it, answer that request, then try again.";
  const m = typeof message === "string" && message ? message : "Something went wrong in your wallet. Try again.";
  return code === 4001 || /rejected|denied/i.test(m) ? "You cancelled the request in your wallet." : m;
}

export const units = (text: string) => parseUnits(text.trim() || "0", DECIMALS);
export const money = (v: bigint, digits = 2) =>
  Number(formatUnits(v, DECIMALS)).toLocaleString("en-US", { maximumFractionDigits: digits });
export const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;
export const ZERO_HANDLE = ("0x" + "0".repeat(64)) as Hex;

/** Decrypts values only this wallet may read. */
export async function reveal(s: Session, contract: Address, handles: readonly Hex[]): Promise<bigint[]> {
  const real = [...new Set(handles.filter((h) => h !== ZERO_HANDLE))];
  const read = () => s.sdk.decryption.decryptValues(real.map((encryptedValue) => ({ encryptedValue, contractAddress: contract })));
  let out: Awaited<ReturnType<typeof read>> = {};
  if (real.length) {
    // A value computed moments ago, or a clock slightly ahead of the chain, is
    // refused at first. The signed permit is kept, so retrying asks for nothing.
    for (let attempt = 0; ; attempt++) {
      try {
        out = await read();
        break;
      } catch (e) {
        if (attempt === 3 || (e as Error).name !== "DecryptionFailedError") throw e;
        await new Promise((r) => setTimeout(r, 2000 * 2 ** attempt));
      }
    }
  }
  return handles.map((h) => BigInt((out as Record<string, bigint>)[h] ?? 0n));
}
