import { encodeAbiParameters, keccak256, type Address, type Hex } from "viem";
import { client, cTokenAbi } from "./chain";
import { factoryAbi, marketAbi } from "./abi";
import { FACTORY } from "./config";

export const PHASES = ["Open", "Closed", "Resolving", "Settled", "Void"] as const;
export type Phase = (typeof PHASES)[number];

export interface Rules { participationBps: number; participationByStake: boolean; sliceBps: readonly number[] }
export interface Round { at: number; participants: Hex; totals: readonly Hex[]; backers: readonly Hex[] }

export interface Market {
  address: Address; title: string; details: string; sponsor: Address; phase: Phase; now: number;
  options: readonly string[]; openedAt: number; closesAt: number; resolveBy: number; freezeAt: number;
  crowd: number; minStake: bigint; pool: bigint; inviteOnly: boolean; openListing: boolean;
  sealed: boolean; commitment: Hex; rules: Rules; walletCount: number;
}

export interface Detail extends Market {
  joinTimes: readonly number[]; betTimes: readonly number[]; inviteCount: number; rounds: readonly Round[]; resultsRequested: boolean; resultHandles: readonly Hex[];
  results: { participants: number; totals: readonly bigint[]; backers: readonly number[] } | null;
  winners: readonly number[]; settledByDefault: boolean; poolWithdrawn: boolean;
  winnerPool: readonly bigint[]; equalShare: bigint; byStakePool: bigint;
  me: null | {
    invited: boolean; backed: boolean; stakeReturned: boolean; rewardClaimed: boolean;
    stakes: readonly Hex[]; stakeTotal: Hex; operator: boolean;
  };
}

const RULES_TYPE = {
  type: "tuple",
  components: [
    { name: "participationBps", type: "uint16" },
    { name: "participationByStake", type: "bool" },
    { name: "sliceBps", type: "uint16[]" },
  ],
} as const;

/** Same hash as keccak256(abi.encode(rules, salt)) in the contract. */
export const commit = (rules: Rules, salt: Hex) => keccak256(encodeAbiParameters([RULES_TYPE, { type: "bytes32" }], [rules, salt]));

function parseMeta(text: string) {
  try {
    const j = JSON.parse(text);
    if (typeof j?.title === "string") return { title: j.title as string, details: typeof j.details === "string" ? j.details : "" };
  } catch { /* plain text */ }
  return { title: text, details: "" };
}

const reader = (address: Address) => <T,>(functionName: string, args: readonly unknown[] = []) =>
  client.readContract({ address, abi: marketAbi, functionName, args } as never) as Promise<T>;

export async function loadMarket(address: Address): Promise<Market> {
  const read = reader(address);
  const [meta, sponsor, phase, options, openedAt, closesAt, resolveBy, freezeAt, crowd, minStake, pool, inviteOnly, openListing, sealed, rules, walletCount, commitment, block] =
    await Promise.all([
      read<string>("metadata"), read<Address>("sponsor"), read<number>("phase"), read<string[]>("options"),
      read<number>("openedAt"), read<number>("closesAt"), read<number>("resolveBy"), read<bigint>("analyticsFreezeAt"),
      read<number>("crowd"), read<bigint>("minStake"), read<bigint>("rewardPool"), read<boolean>("inviteOnly"),
      read<boolean>("openListing"), read<boolean>("sealedRules"), read<Rules>("rules"), read<bigint>("walletCount"), read<Hex>("commitment"), client.getBlock(),
    ]);
  return {
    address, ...parseMeta(meta), sponsor, phase: PHASES[phase], options, openedAt, closesAt, resolveBy,
    freezeAt: Number(freezeAt), crowd, minStake, pool, inviteOnly, openListing, sealed, commitment, rules,
    walletCount: Number(walletCount), now: Number(block.timestamp),
  };
}

export async function loadDetail(address: Address, token: Address, account?: Address): Promise<Detail> {
  const read = reader(address);
  const base = await loadMarket(address);
  const [joinTimes, betTimes, inviteCount, rounds, resultsRequested, resultHandles, results, winners, settledByDefault, poolWithdrawn, equalShare, byStakePool, winnerPool, me] =
    await Promise.all([
      read<number[]>("joinTimes"), read<number[]>("betTimes"), read<bigint>("inviteCount"), read<Round[]>("rounds"), read<boolean>("resultsRequested"), read<Hex[]>("resultHandles"),
      read<[number, bigint[], number[]]>("results"), read<bigint[]>("winners"), read<boolean>("settledByDefault"),
      read<boolean>("poolWithdrawn"), read<bigint>("equalShare"), read<bigint>("byStakePool"),
      Promise.all(base.options.map((_, k) => read<bigint>("winnerPool", [BigInt(k)]))),
      account
        ? Promise.all([
            read<boolean>("invited", [account]), read<boolean>("hasCalledBack", [account]), read<boolean>("stakeReturned", [account]),
            read<boolean>("rewardClaimed", [account]), read<[Hex[], Hex]>("positionOf", [account]),
            client.readContract({ address: token, abi: cTokenAbi, functionName: "isOperator", args: [account, address] }),
          ])
        : null,
    ]);
  return {
    ...base, joinTimes, betTimes, inviteCount: Number(inviteCount), rounds, resultsRequested, resultHandles,
    results: results[0] > 0 ? { participants: results[0], totals: results[1], backers: results[2] } : null,
    winners: winners.map(Number), settledByDefault, poolWithdrawn, equalShare, byStakePool, winnerPool,
    me: me && {
      invited: me[0], backed: me[1], stakeReturned: me[2], rewardClaimed: me[3],
      stakes: me[4][0], stakeTotal: me[4][1], operator: me[5],
    },
  };
}

export async function listMarkets(limit = 30): Promise<Market[]> {
  const page = await client.readContract({ address: FACTORY, abi: factoryAbi, functionName: "getMarkets", args: [0n, BigInt(limit)] });
  return Promise.all(page.map(loadMarket));
}

/** A settled market, with what's needed to judge it. */
export interface Past {
  address: Address; title: string; options: readonly string[]; closesAt: number; pool: bigint;
  totals: readonly bigint[]; backers: readonly number[]; winners: readonly number[];
  winnerPool: readonly bigint[]; equalShare: bigint; byStakePool: bigint; mine: readonly Hex[] | null;
}

/** Settled markets, oldest first. */
export async function loadHistory(account?: Address): Promise<Past[]> {
  const settled = (await listMarkets(100)).filter((m) => m.phase === "Settled");
  const past = await Promise.all(settled.map(async (m): Promise<Past> => {
    const read = reader(m.address);
    const [results, winners, equalShare, byStakePool, winnerPool, joined] = await Promise.all([
      read<[number, bigint[], number[]]>("results"), read<bigint[]>("winners"), read<bigint>("equalShare"), read<bigint>("byStakePool"),
      Promise.all(m.options.map((_, k) => read<bigint>("winnerPool", [BigInt(k)]))),
      account ? read<boolean>("hasCalledBack", [account]) : false,
    ]);
    const mine = joined ? (await read<[Hex[], Hex]>("positionOf", [account]))[0] : null;
    return { address: m.address, title: m.title, options: m.options, closesAt: m.closesAt, pool: m.pool, totals: results[1], backers: results[2], winners: winners.map(Number), winnerPool, equalShare, byStakePool, mine };
  }));
  return past.sort((a, b) => a.closesAt - b.closesAt);
}

/** Brier score turned round: 100 is all on the winner, 0 all on one wrong option. */
export const score = (shares: readonly number[], winner: number) =>
  100 * (1 - shares.reduce((a, s, k) => a + (s - (k === winner ? 1 : 0)) ** 2, 0) / 2);

export const rewardOf = (m: Detail, stakes: readonly bigint[]) =>
  m.phase === "Settled" && m.results ? rewardFrom({ ...m, totals: m.results.totals }, stakes) : 0n;

/** What the contract pays this position, from the public settlement figures. */
export function rewardFrom(m: Pick<Past, "totals" | "winners" | "winnerPool" | "equalShare" | "byStakePool">, stakes: readonly bigint[]): bigint {
  const rate = (pool: bigint, total: bigint) => (total === 0n ? 0n : (pool << 64n) / total);
  const mine = stakes.reduce((a, b) => a + b, 0n);
  if (mine === 0n) return 0n;
  const all = m.totals.reduce((a, b) => a + b, 0n);
  let sum = mine * rate(m.byStakePool, all) + (m.equalShare << 64n);
  for (const k of m.winners) sum += (stakes[k] ?? 0n) * rate(m.winnerPool[k], m.totals[k]);
  return sum >> 64n;
}

export function describeRules(r: Rules): string {
  const parts = [];
  const pct = (b: number) => `${+(b / 100).toFixed(2)}%`;
  if (r.sliceBps.length === 1) parts.push(`${pct(r.sliceBps[0])} to backers of the winning option`);
  if (r.sliceBps.length > 1) parts.push(`${r.sliceBps.map(pct).join(" / ")} to backers of the top ${r.sliceBps.length} options`);
  if (r.participationBps) parts.push(`${pct(r.participationBps)} to everyone who took part, ${r.participationByStake ? "by stake" : "in equal shares"}`);
  const text = parts.join(", and ");
  return text.charAt(0).toUpperCase() + text.slice(1) + ".";
}

/** The sealed rules and their key, needed again to name the winners. */
export interface RulesKey { rules: Rules; salt: Hex }
const keyName = (commitment: Hex) => `om2:rules:${commitment}`;
export const saveKey = (k: RulesKey) => localStorage.setItem(keyName(commit(k.rules, k.salt)), JSON.stringify(k));
export function parseKey(text: string | null, commitment: Hex): RulesKey | null {
  try {
    const k = JSON.parse(text ?? "") as RulesKey;
    return commit(k.rules, k.salt) === commitment ? k : null;
  } catch { return null; }
}
export const findKey = (commitment: Hex) => parseKey(localStorage.getItem(keyName(commitment)), commitment);
