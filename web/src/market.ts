import { encodeAbiParameters, keccak256, type Address, type Hex } from "viem";
import { client, cTokenAbi } from "./chain";
import { factoryAbi, marketAbi } from "./abi";
import { FACTORY } from "./config";

export const PHASES = ["Open", "Closed", "Resolving", "Settled", "Void"] as const;
export type Phase = (typeof PHASES)[number];

export interface Rules { participationBps: number; participationByStake: boolean; sliceBps: readonly number[] }
export interface Round { at: number; participants: Hex; totals: readonly Hex[]; backers: readonly Hex[]; atLeast: readonly Hex[] }
export interface Group { name: string; participants: number; totals: readonly bigint[]; backers: readonly number[] }

export interface Market {
  address: Address; title: string; details: string; sponsor: Address; phase: Phase; now: number;
  options: readonly string[]; openedAt: number; closesAt: number; resolveBy: number; freezeAt: number;
  crowd: number; minStake: bigint; pool: bigint; inviteOnly: boolean; openListing: boolean;
  sealed: boolean; commitment: Hex; rules: Rules; walletCount: number;
  /** Backers spread one stake over the options. The contract then counts stake x percent. */
  forecasts: boolean;
}

export interface Detail extends Market {
  joinTimes: readonly number[]; betTimes: readonly number[]; inviteCount: number; rounds: readonly Round[]; resultsRequested: boolean; resultHandles: readonly Hex[];
  results: { participants: number; totals: readonly bigint[]; backers: readonly number[]; atLeast: readonly number[] } | null;
  /** Totals as the contract keeps them, for exact rewards. */
  rawTotals: readonly bigint[]; spread: bigint; top: bigint; edges: readonly bigint[];
  groups: readonly string[]; groupHandles: readonly (readonly Hex[])[]; groupResults: readonly Group[] | null;
  winners: readonly number[]; settledByDefault: boolean; poolWithdrawn: boolean;
  winnerPool: readonly bigint[]; equalShare: bigint; byStakePool: bigint;
  me: null | {
    invited: boolean; backed: boolean; stakeReturned: boolean; rewardClaimed: boolean;
    stakes: readonly Hex[]; stakeTotal: Hex; operator: boolean; group: number;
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

/** What one USDC of stake counts as in the contract's totals. */
export const unitOf = (m: { forecasts: boolean }) => (m.forecasts ? 100n : 1n);

const reader = (address: Address) => <T,>(functionName: string, args: readonly unknown[] = []) =>
  client.readContract({ address, abi: marketAbi, functionName, args } as never) as Promise<T>;

export async function loadMarket(address: Address): Promise<Market> {
  const read = reader(address);
  const [meta, sponsor, phase, options, openedAt, closesAt, resolveBy, freezeAt, crowd, minStake, pool, inviteOnly, openListing, sealed, rules, walletCount, commitment, forecasts, block] =
    await Promise.all([
      read<string>("metadata"), read<Address>("sponsor"), read<number>("phase"), read<string[]>("options"),
      read<number>("openedAt"), read<number>("closesAt"), read<number>("resolveBy"), read<bigint>("analyticsFreezeAt"),
      read<number>("crowd"), read<bigint>("minStake"), read<bigint>("rewardPool"), read<boolean>("inviteOnly"),
      read<boolean>("openListing"), read<boolean>("sealedRules"), read<Rules>("rules"), read<bigint>("walletCount"), read<Hex>("commitment"), read<boolean>("forecasts"), client.getBlock(),
    ]);
  return {
    address, ...parseMeta(meta), sponsor, phase: PHASES[phase], options, openedAt, closesAt, resolveBy,
    freezeAt: Number(freezeAt), crowd, minStake, pool, inviteOnly, openListing, sealed, commitment, rules, forecasts,
    walletCount: Number(walletCount), now: Number(block.timestamp),
  };
}

export async function loadDetail(address: Address, token: Address, account?: Address): Promise<Detail> {
  const read = reader(address);
  const base = await loadMarket(address);
  const unit = unitOf(base);
  const [joinTimes, betTimes, inviteCount, rounds, resultsRequested, resultHandles, results, winners, settledByDefault, poolWithdrawn, equalShare, byStakePool, spread, top, sizes, groups, groupHandles, groupResults, winnerPool, me] =
    await Promise.all([
      read<number[]>("joinTimes"), read<number[]>("betTimes"), read<bigint>("inviteCount"), read<Round[]>("rounds"), read<boolean>("resultsRequested"), read<Hex[]>("resultHandles"),
      read<[number, bigint[], number[]]>("results"), read<bigint[]>("winners"), read<boolean>("settledByDefault"),
      read<boolean>("poolWithdrawn"), read<bigint>("equalShare"), read<bigint>("byStakePool"),
      read<bigint>("finalSpread"), read<bigint>("finalTop"), read<[bigint[], number[]]>("sizes"), read<string[]>("groups"),
      read<Hex[][]>("groupHandles"), read<Omit<Group, "name">[]>("groupResults"),
      Promise.all(base.options.map((_, k) => read<bigint>("winnerPool", [BigInt(k)]))),
      account
        ? Promise.all([
            read<boolean>("invited", [account]), read<boolean>("hasCalledBack", [account]), read<boolean>("stakeReturned", [account]),
            read<boolean>("rewardClaimed", [account]), read<[Hex[], Hex]>("positionOf", [account]),
            client.readContract({ address: token, abi: cTokenAbi, functionName: "isOperator", args: [account, address] }),
            read<number>("groupOf", [account]),
          ])
        : null,
    ]);
  return {
    ...base, rawTotals: results[1], spread, top, edges: sizes[0], groups, groupHandles,
    groupResults: groupResults.length ? groupResults.map((g, i) => ({ ...g, name: groups[i], totals: g.totals.map((t) => t / unit) })) : null,
    joinTimes, betTimes, inviteCount: Number(inviteCount), rounds, resultsRequested, resultHandles,
    results: results[0] > 0 ? { participants: results[0], totals: results[1].map((t) => t / unit), backers: results[2], atLeast: sizes[1] } : null,
    winners: winners.map(Number), settledByDefault, poolWithdrawn, equalShare, byStakePool, winnerPool,
    me: me && {
      invited: me[0], backed: me[1], stakeReturned: me[2], rewardClaimed: me[3],
      stakes: me[4][0], stakeTotal: me[4][1], operator: me[5], group: me[6],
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
  winnerPool: readonly bigint[]; equalShare: bigint; byStakePool: bigint; forecasts: boolean; spread: bigint; mine: readonly Hex[] | null;
}

/** Settled markets, oldest first. */
export async function loadHistory(account?: Address): Promise<Past[]> {
  const settled = (await listMarkets(100)).filter((m) => m.phase === "Settled");
  const past = await Promise.all(settled.map(async (m): Promise<Past> => {
    const read = reader(m.address);
    const [results, winners, equalShare, byStakePool, winnerPool, spread, joined] = await Promise.all([
      read<[number, bigint[], number[]]>("results"), read<bigint[]>("winners"), read<bigint>("equalShare"), read<bigint>("byStakePool"),
      Promise.all(m.options.map((_, k) => read<bigint>("winnerPool", [BigInt(k)]))), read<bigint>("finalSpread"),
      account ? read<boolean>("hasCalledBack", [account]) : false,
    ]);
    const mine = joined ? (await read<[Hex[], Hex]>("positionOf", [account]))[0] : null;
    return { address: m.address, title: m.title, options: m.options, closesAt: m.closesAt, pool: m.pool, totals: results[1], backers: results[2], winners: winners.map(Number), winnerPool, equalShare, byStakePool, forecasts: m.forecasts, spread, mine };
  }));
  return past.sort((a, b) => a.closesAt - b.closesAt);
}

/** Brier score turned round: 100 is all on the winner, 0 all on one wrong option. */
export const score = (shares: readonly number[], winner: number) =>
  100 * (1 - shares.reduce((a, s, k) => a + (s - (k === winner ? 1 : 0)) ** 2, 0) / 2);

export const rewardOf = (m: Detail, stakes: readonly bigint[]) =>
  m.phase === "Settled" && m.results ? rewardFrom({ ...m, totals: m.rawTotals }, stakes) : 0n;

/** What the contract pays this position, from the public settlement figures. Stakes are raw. */
export function rewardFrom(m: Pick<Past, "totals" | "winners" | "winnerPool" | "equalShare" | "byStakePool" | "forecasts" | "spread">, stakes: readonly bigint[]): bigint {
  const rate = (pool: bigint, total: bigint) => (total === 0n ? 0n : (pool << 64n) / total);
  const unit = unitOf(m);
  const mine = stakes.reduce((a, b) => a + b, 0n) / unit;
  if (mine === 0n) return 0n;
  const all = m.totals.reduce((a, b) => a + b, 0n) / unit;
  let sum = mine * rate(m.byStakePool, all) + (m.equalShare << 64n);
  if (m.forecasts && m.winners.length) {
    // By stake and accuracy together: see _resolveForecast in the contract.
    const k = m.winners[0], pool = m.winnerPool[k], full = 20000n * all;
    const scored = (stake: bigint, on: bigint, spread: bigint) => 10000n * stake + 200n * on - spread;
    const spread = stakes.reduce((a, s) => a + (s * s) / mine, 0n);
    sum += mine * (((pool << 64n) * (full - scored(all, m.totals[k], m.spread))) / (full * all));
    sum += scored(mine, stakes[k] ?? 0n, spread) * rate(pool, full);
  } else for (const k of m.winners) sum += (stakes[k] ?? 0n) * rate(m.winnerPool[k], m.totals[k]);
  return sum >> 64n;
}

export function describeRules(r: Rules, forecasts = false): string {
  const parts = [];
  const pct = (b: number) => `${+(b / 100).toFixed(2)}%`;
  if (forecasts) parts.push(`${pct(r.sliceBps[0])} to forecasters, by stake and accuracy`);
  else if (r.sliceBps.length === 1) parts.push(`${pct(r.sliceBps[0])} to backers of the winning option`);
  else if (r.sliceBps.length > 1) parts.push(`${r.sliceBps.map(pct).join(" / ")} to backers of the top ${r.sliceBps.length} options`);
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
