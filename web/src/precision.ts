import { formatUnits, parseUnits, type Address, type Hex } from "viem";
import { client, cTokenAbi } from "./chain";
import { oracleAbi, precisionAbi, precisionFactoryAbi } from "./abi";
import { FEEDS, ORACLES, PRECISIONS } from "./config";

export const STAGES = ["Open", "Waiting", "Scoring", "Counting", "Settled", "Void"] as const;
/** In the contract's order. "Signal" reads an opportunity market, which this site no longer has. */
export const SOURCES = ["Named", "Signal", "Feed"] as const;
const PERFECT = 10_000n;

export const GROUPS = { crypto: "Crypto", stocks: "Stocks", fx: "FX", weather: "Weather", tech: "Tech", sports: "Sports", other: "Other" };
export type Group = keyof typeof GROUPS;
// The first ones opened before there were groups.
const EARLY: Record<string, Group> = { naira: "fx", lagos: "weather", quakes: "weather", viem: "tech", "bsc-tvl": "crypto", "bsc-dex": "crypto", "cake-fees": "crypto" };
const groupOf = (j: { group?: unknown; recipe?: unknown }, feed: boolean): Group =>
  typeof j.group === "string" && Object.hasOwn(GROUPS, j.group) ? (j.group as Group)
    : typeof j.recipe === "string" && Object.hasOwn(EARLY, j.recipe) ? EARLY[j.recipe] : feed ? "crypto" : "other";

export interface Precision {
  address: Address; group: Group; title: string; details: string; creator: Address; stage: (typeof STAGES)[number]; now: number;
  unit: string; source: (typeof SOURCES)[number]; from: Address; decimals: number;
  openedAt: number; closesAt: number; answerAt: number; resolveBy: number; relative: boolean; cutoff: bigint;
  minStake: bigint; maxStake: bigint; bonus: bigint; crowd: number; players: number; joinTimes: readonly number[];
  answer: bigint | null; reach: bigint; scored: number; staked: bigint; points: bigint; people: number; bonusWithdrawn: boolean;
  link: string | null; oracle: null | Oracle;
  /** From version 2, predictions can be sold. Only filled in when one market is loaded on its own. */
  version: number; positions: Position[]; offers: Offer[];
  me: null | { played: boolean; claimed: boolean; may: boolean; operator: boolean; guess: Hex; stake: Hex; points: Hex };
}

export interface Position { id: number; owner: Address; claimed: boolean; listed: boolean; bought: boolean; guess: Hex; stake: Hex; points: Hex }
export interface Offer { id: number; position: number; buyer: Address; expiresAt: number; status: "Open" | "Tried" | "Cancelled"; deposit: Hex; paid: Hex }

export interface Oracle {
  status: "None" | "Proposed" | "Disputed" | "Final" | "Expired"; proposer: Address; challenger: Address; value: bigint; counter: bigint;
  challengeBy: number; proposeBy: number; bond: bigint; council: number; threshold: number; onCouncil: boolean;
}

async function loadOracle(at: Address, market: Address, resolveBy: number, account?: Address): Promise<Oracle> {
  const read = <T,>(functionName: string, args: readonly unknown[] = []) =>
    client.readContract({ address: at, abi: oracleAbi, functionName, args } as never) as Promise<T>;
  const [[status, proposer, challenger, value, counter, since], window, councilTime, bond, council, threshold] = await Promise.all([
    read<[number, Address, Address, bigint, bigint, number]>("answers", [market]), read<number>("window"), read<number>("councilTime"),
    read<bigint>("bond"), read<Address[]>("council"), read<bigint>("threshold"),
  ]);
  return {
    status: (["None", "Proposed", "Disputed", "Final", "Expired"] as const)[status], proposer, challenger, value, counter,
    challengeBy: since + window, proposeBy: resolveBy - window - councilTime, bond, council: council.length, threshold: Number(threshold),
    onCouncil: council.some((c) => c.toLowerCase() === account?.toLowerCase()),
  };
}

interface RawConfig {
  metadata: string; unit: string; source: number; from: Address; decimals: number;
  closesAt: number; answerAt: number; resolveBy: number; relative: boolean; cutoff: bigint; minStake: bigint; maxStake: bigint; bonus: bigint; crowd: number;
}

export async function loadPrecision(address: Address, token?: Address, account?: Address, whole = true): Promise<Precision> {
  const read = <T,>(functionName: string, args: readonly unknown[] = []) =>
    client.readContract({ address, abi: precisionAbi, functionName, args } as never) as Promise<T>;
  const [c, creator, stage, openedAt, joinTimes, answered, answer, reach, scored, staked, points, people, bonusWithdrawn, me, block, version] = await Promise.all([
    read<RawConfig>("config"), read<Address>("creator"), read<number>("phase"), read<number>("openedAt"), read<number[]>("joinTimes"),
    read<boolean>("answered"), read<bigint>("answer"), read<bigint>("reach"), read<bigint>("scored"), read<bigint>("finalStaked"),
    read<bigint>("finalPoints"), read<number>("finalPeople"), read<boolean>("bonusWithdrawn"),
    account && token ? Promise.all([
      read<boolean>("hasPlayed", [account]), read<boolean>("claimed", [account]), read<boolean>("mayPlay", [account]),
      client.readContract({ address: token, abi: cTokenAbi, functionName: "isOperator", args: [account, address] }),
      read<[Hex, Hex, Hex]>("positionOf", [account]),
    ]) : null,
    client.getBlock(), read<bigint>("VERSION").then(Number),
  ]);
  const [held, offered] = whole && version >= 2
    ? await Promise.all([read<Omit<Position, "id">[]>("positions"), read<(Omit<Offer, "id" | "status"> & { status: number })[]>("offers")]) : [[], []];
  const positions = held.map((x, id) => ({ ...x, id }));
  // A wallet that only bought hasn't made a prediction of its own.
  const made = (who: Address) => positions.some((x) => !x.bought && x.owner.toLowerCase() === who.toLowerCase());
  let title = c.metadata, details = "", link: string | null = null, group = groupOf({}, SOURCES[c.source] === "Feed");
  try {
    const j = JSON.parse(c.metadata);
    if (typeof j?.title === "string") { title = j.title; details = typeof j.details === "string" ? j.details : ""; }
    group = groupOf(j ?? {}, SOURCES[c.source] === "Feed");
    if (typeof j?.link === "string" && URL.canParse(j.link) && new URL(j.link).protocol === "https:") link = j.link;
  } catch { /* plain text */ }
  const oracle = SOURCES[c.source] === "Named" && ORACLES.some((o) => o.toLowerCase() === c.from.toLowerCase()) ? await loadOracle(c.from, address, c.resolveBy, account) : null;
  return {
    address, ...c, group, title, details, link, oracle, creator, stage: STAGES[stage], source: SOURCES[c.source], openedAt, joinTimes, players: joinTimes.length,
    answer: answered ? answer : null, reach, scored: Number(scored), staked, points, people, bonusWithdrawn, now: Number(block.timestamp),
    version, positions, offers: offered.map((o, id) => ({ ...o, id, status: (["Open", "Tried", "Cancelled"] as const)[o.status] })),
    me: me && { played: version >= 2 ? made(account!) : me[0], claimed: me[1], may: me[2], operator: me[3], guess: me[4][0], stake: me[4][1], points: me[4][2] },
  };
}

/** Open ones first, soonest to close at the top; then the rest, newest first. Finished ones nobody played are left out. */
export async function listPrecision(limit = 200): Promise<Precision[]> {
  const load = async (factory: Address) => {
    const page = await client.readContract({ address: factory, abi: precisionFactoryAbi, functionName: "getMarkets", args: [0n, BigInt(limit)] });
    return (await Promise.all(page.map((a) => loadPrecision(a, undefined, undefined, false)))).filter((p) => p.source !== "Signal");
  };
  const [latest, ...before] = await Promise.all(PRECISIONS.map(load));
  const all = [...latest, ...before.flat().filter((p) => p.players > 0)];
  const open = all.filter((p) => p.stage === "Open").sort((a, b) => a.closesAt - b.closesAt);
  return [...open, ...all.filter((p) => p.stage !== "Open" && p.players > 0)];
}

/** A market's number with its unit: "41.3%", "612.40 USD". */
export function figure(v: bigint, p: Pick<Precision, "decimals" | "unit">): string {
  const n = Number(formatUnits(v, p.decimals)).toLocaleString("en-US", { maximumFractionDigits: p.decimals });
  return p.unit === "%" ? `${n}%` : `${n} ${p.unit}`.trim();
}
export function parseFigure(text: string, decimals: number): bigint {
  const t = text.replace(/[,\s%]/g, "");
  if (!/^\d+(\.\d+)?$/.test(t)) throw new Error("Write the number in digits, like 41.3.");
  if ((t.split(".")[1] ?? "").length > decimals) throw new Error(decimals ? `Use up to ${decimals} decimal places.` : "Use a whole number.");
  return parseUnits(t, decimals);
}

/** How close a prediction was, from 0 to 10,000, exactly as the contract rounds it. */
export function closeness(guess: bigint, p: Pick<Precision, "answer" | "reach">): bigint {
  const off = guess > p.answer! ? guess - p.answer! : p.answer! - guess;
  return off >= p.reach ? 0n : ((p.reach - off) * PERFECT) / p.reach;
}
/** What each staked USDC came back as, for a given closeness. */
export const multiple = (p: Precision, close: number) =>
  p.points ? (close * Number(PERFECT) * Number(p.staked + p.bonus)) / Number(p.points) : 0;
export const payout = (p: Precision, points: bigint) =>
  p.points ? (points * (((p.staked + p.bonus) << 64n) / p.points)) >> 64n : 0n;

/** How far off still earns something. */
export function reachText(p: Pick<Precision, "relative" | "cutoff" | "decimals" | "unit">): string {
  if (p.relative) return `${Number(p.cutoff) / 100}% away from the answer`;
  return p.unit === "%" ? `${formatUnits(p.cutoff, p.decimals)} points off` : `${figure(p.cutoff, p)} off`;
}
/** The distance that earns nothing if the answer were `v`. */
export const reachAt = (p: Pick<Precision, "relative" | "cutoff">, v: bigint) => {
  const r = p.relative ? (v * p.cutoff) / 10_000n : p.cutoff;
  return r === 0n ? 1n : r;
};

export const feedName = (a: Address) => FEEDS.find((f) => f.address.toLowerCase() === a.toLowerCase())?.name;

const feedAbi = [
  { type: "function", name: "latestRoundData", stateMutability: "view", inputs: [], outputs: [{ type: "uint80" }, { type: "int256" }, { type: "uint256" }, { type: "uint256" }, { type: "uint80" }] },
  { type: "function", name: "getRoundData", stateMutability: "view", inputs: [{ type: "uint80" }], outputs: [{ type: "uint80" }, { type: "int256" }, { type: "uint256" }, { type: "uint256" }, { type: "uint80" }] },
] as const;

/** The latest price, in the feed's own units. */
export const latestPrice = async (feed: Address) => (await client.readContract({ address: feed, abi: feedAbi, functionName: "latestRoundData" }))[1];

/** The first round at or after `t`: steps back in doubling jumps, then halves the gap. */
export async function firstRoundAt(feed: Address, t: number): Promise<bigint> {
  const at = async (id: bigint) => Number((await client.readContract({ address: feed, abi: feedAbi, functionName: "getRoundData", args: [id] }))[3]);
  const [latest, , , updated] = await client.readContract({ address: feed, abi: feedAbi, functionName: "latestRoundData" });
  if (Number(updated) < t) throw new Error("The price feed hasn't updated since the agreed time. Try again in a few minutes.");
  const first = (latest >> 64n) << 64n; // rounds are numbered from here
  let after = latest, before = latest;
  for (let jump = 1n; ; jump *= 2n) {
    before = latest - jump;
    if (before <= first) { before = first; break; }
    if ((await at(before)) < t) break;
    after = before;
  }
  while (after - before > 1n) {
    const mid = (after + before) / 2n;
    if ((await at(mid)) < t) before = mid; else after = mid;
  }
  return after;
}
