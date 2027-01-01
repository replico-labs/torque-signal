// Keeps predictions going: opens the next one for everything in sources.mjs,
// brings in answers, objects to wrong ones, and pays out.
//
//   node bot/run.mjs --check        read recent answers from every source; no wallet needed
//   node bot/run.mjs --dry          say what it would do, and do nothing
//                                   (--at=2027-01-05T12:00Z pretends it is then)
//   BOT_KEY=0x… node bot/run.mjs    one round
//   … --every=15                    a round every 15 minutes, until stopped
//   … --every=15 --for=80          the same, for 80 minutes
//   … --only=bnb,sports             just these sources or groups
//
// It keeps no files. Everything it needs to know is on the chain, so it can
// stop, move or miss a day and carry on. Run it from one place at a time.
import { createPublicClient, createWalletClient, formatUnits, http, maxUint256, parseAbi, parseUnits } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { bscTestnet } from "viem/chains";
import { MemoryStorage, ZamaSDK } from "@zama-fhe/sdk";
import { createConfig } from "@zama-fhe/sdk/viem";
import { node } from "@zama-fhe/sdk/node";
import { bscTestnet as bscFhe } from "@zama-fhe/sdk/chains";
import { readFileSync } from "node:fs";
import { oracleAbi, precisionAbi, precisionFactoryAbi } from "../src/abi.ts";
import { forget, measure, plan, recent, SOURCES } from "./sources.mjs";

const flag = (n) => process.argv.find((a) => a === `--${n}` || a.startsWith(`--${n}=`))?.split("=")[1] ?? process.argv.includes(`--${n}`);
const settings = Object.fromEntries(readFileSync(new URL("../.env.production", import.meta.url), "utf8").split("\n").filter((l) => l.includes("=")).map((l) => l.split("=")));
const FACTORY = process.env.PRECISION ?? settings.VITE_PRECISION;
const ORACLE = process.env.ORACLE ?? settings.VITE_ORACLE;
// Earlier ones: nothing new opens there, but what was played still gets settled.
const before = (name) => (settings[name] ? settings[name].trim().split(",") : []);
const FACTORIES = [FACTORY, ...before("VITE_PRECISION_BEFORE")], ORACLES = [ORACLE, ...before("VITE_ORACLE_BEFORE")];
const RPC = process.env.RPC || "https://bsc-testnet-rpc.publicnode.com";
const DRY = flag("dry");
const only = typeof flag("only") === "string" ? flag("only").split(",") : null;
const list = SOURCES.filter((s) => !only || only.includes(s.id) || only.includes(s.group));
// One from each group in turn, so that running low on BNB doesn't leave a group empty.
const place = new Map(), inGroup = {};
for (const s of list) place.set(s, (inGroup[s.group] = (inGroup[s.group] ?? 0) + 1));
list.sort((a, b) => place.get(a) - place.get(b));
const DAY = 86400;
const LOOK_BACK = 400; // newest markets examined each round
const KEEP = parseUnits("0.0004", 18); // BNB held back from opening, so open ones can always be settled

const log = (s) => console.log(`${new Date().toISOString().slice(11, 19)}  ${s}`);

if (flag("check")) {
  let bad = 0;
  await Promise.all(list.map(async (s) => {
    if (s.feed) return; // read on this chain when it settles
    try {
      const got = [];
      for (const k of await recent(s, Date.now() / 1000)) got.push(await measure(s, k));
      if (got.includes(null) || !got.length) bad++;
      console.log(`${got.includes(null) || !got.length ? "LATE" : "ok  "} ${s.group.padEnd(8)} ${s.id.padEnd(11)} ${got.map((v) => (v === null ? "–" : formatUnits(v, s.decimals))).join("  ")} ${s.unit}`);
    } catch (e) { bad++; console.log(`FAIL ${s.group.padEnd(8)} ${s.id.padEnd(11)} ${e.cause?.message ?? e.message}`); }
  }));
  process.exit(bad ? 1 : 0);
}

const transport = http(RPC, { batch: true, retryCount: 6, retryDelay: 800 });
const chain = createPublicClient({ chain: bscTestnet, transport, batch: { multicall: { batchSize: 8192 } }, pollingInterval: 1000 });
// Wallets copy the key with or without 0x in front. Never print it.
const key = (process.env.BOT_KEY ?? "").trim().replace(/^["']|["']$/g, "").replace(/^0x/i, "");
const stop = (why) => { console.error(process.env.GITHUB_ACTIONS ? `::error::${why}` : why); process.exit(1); };
if (!key && !DRY) stop("BOT_KEY is missing. Set it to the private key of a wallet with a little test BNB, or use --dry.");
if (key && !/^[0-9a-f]{64}$/i.test(key)) stop(key.length === 40 ? "BOT_KEY is a wallet address. It has to be the private key." : `BOT_KEY isn't a private key: that's 64 characters from 0-9 and a-f, and this has ${key.length}.`);
const account = key ? privateKeyToAccount(`0x${key}`) : null;
const wallet = account && createWalletClient({ account, chain: bscTestnet, transport });
// Markets this bot is responsible for: its own, and those opened by wallets listed
// in ALSO, such as an earlier bot. Anyone else could put our labels on theirs.
const ours = new Set([account?.address, ...(process.env.ALSO ?? "").split(",")].filter(Boolean).map((a) => a.trim().toLowerCase()));
const read = (address, abi, functionName, args = []) => chain.readContract({ address, abi, functionName, args });
const same = (a, b) => a.toLowerCase() === b.toLowerCase();

const tokenAbi = parseAbi([
  "function underlying() view returns (address)", "function mint(address,uint256)", "function approve(address,uint256) returns (bool)",
  "function balanceOf(address) view returns (uint256)", "function allowance(address,address) view returns (uint256)",
]);
const feedAbi = parseAbi(["function latestRoundData() view returns (uint80,int256,uint256,uint256,uint80)", "function getRoundData(uint80) view returns (uint80,int256,uint256,uint256,uint80)"]);

async function send(what, address, abi, functionName, args = []) {
  if (DRY) return log(`would ${what}`);
  for (let attempt = 1; ; attempt++) {
    try {
      const call = { account, address, abi, functionName, args };
      const gas = ((await chain.estimateContractGas(call)) * 13n) / 10n;
      const hash = await wallet.writeContract({ ...call, gas });
      const r = await chain.waitForTransactionReceipt({ hash, timeout: 120_000 });
      if (r.status !== "success") throw new Error(`reverted: ${hash}`);
      return log(`${what}  ${hash}`);
    } catch (e) {
      // A public node can be a block behind. Never resend what may have landed.
      if (attempt === 3 || /reverted: 0x|Timed out|nonce/i.test(e.message)) throw e;
      await new Promise((ok) => setTimeout(ok, 3000 * attempt));
    }
  }
}

async function open(s, markets, now) {
  for (const q of await plan(s, now)) {
    if (markets.some((m) => m.recipe === s.id && m.day === q.key)) continue;
    await send(`open "${q.title}"`, FACTORY, precisionFactoryAbi, "createMarket", [{
      metadata: JSON.stringify({ title: q.title, details: q.details, link: s.link, group: s.group, recipe: s.id, day: q.key }),
      unit: s.unit, source: s.feed ? 2 : 0, from: s.feed ?? ORACLE, metric: 0, option: 0, decimals: s.decimals,
      closesAt: q.closesAt, answerAt: q.answerAt, resolveBy: q.answerAt + 7 * DAY,
      relative: !s.points, cutoff: s.points ? parseUnits(String(s.cutoff), s.decimals) : BigInt(Math.round(s.cutoff * 100)),
      minStake: 10_000_000n, maxStake: 1_000_000_000n, bonus: 0n, crowd: 3,
    }]);
  }
}

/** The first price at or after `t`, or null if the feed hasn't updated since. */
async function roundAt(feed, t) {
  const at = async (id) => Number((await read(feed, feedAbi, "getRoundData", [id]))[3]);
  const [latest, , , updated] = await read(feed, feedAbi, "latestRoundData");
  if (Number(updated) < t) return null;
  const first = (latest >> 64n) << 64n;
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

/** Has the bond ready. The test USDC can be minted by anyone. */
async function bondReady(oracle) {
  const [usd, bond] = await Promise.all([read(oracle, oracleAbi, "bondToken"), read(oracle, oracleAbi, "bond")]);
  if ((await read(usd, tokenAbi, "balanceOf", [account.address])) < bond) await send("mint test USDC for the bond", usd, tokenAbi, "mint", [account.address, bond * 10n]);
  if ((await read(usd, tokenAbi, "allowance", [account.address, oracle])) < bond) await send("approve the bond", usd, tokenAbi, "approve", [oracle, maxUint256]);
}

async function oracleStep(m, now) {
  const oracle = m.config.from;
  let s = m.source;
  // The list may have changed since this one opened. A number in other units would be wrong.
  if (s && (s.unit !== m.config.unit || s.decimals !== m.config.decimals)) { log(`"${m.title}" is counted in ${m.config.unit}, and the list now says ${s.unit}: answer it on the site`); s = undefined; }
  const [status, , , value, , proposedAt] = await read(oracle, oracleAbi, "answers", [m.address]);
  const window = await read(oracle, oracleAbi, "window");
  const say = (v) => `${formatUnits(v, m.config.decimals)} ${m.config.unit}`;
  if (status === 0 && s) {
    const v = await measure(s, m.day);
    if (v === null) return log(`${s.id} ${m.day}: not published yet`);
    if (!DRY) await bondReady(oracle);
    return send(`propose ${say(v)} for "${m.title}"`, oracle, oracleAbi, "propose", [m.address, v, s.url(m.day)]);
  }
  if (status !== 1) return;
  if (now >= proposedAt + window) return send(`finalize ${say(value)} for "${m.title}"`, oracle, oracleAbi, "finalize", [m.address]);
  if (!s) return;
  const v = await measure(s, m.day);
  if (v === null) return;
  // Sources correct themselves a little. Object only when it would change scores.
  const reach = m.config.relative ? (v * m.config.cutoff) / 10_000n : m.config.cutoff;
  const off = v > value ? v - value : value - v;
  if (off * 10n <= reach || off === 0n) return;
  if (!DRY) await bondReady(oracle);
  await send(`challenge ${say(value)} with ${say(v)} for "${m.title}"`, oracle, oracleAbi, "challenge", [m.address, v, s.url(m.day)]);
}

let zama;
async function count(m) {
  while ((await read(m.address, precisionAbi, "phase")) === 2) {
    await send(`score players of "${m.title}"`, m.address, precisionAbi, "score", [5n]);
    if (DRY) return;
  }
  if ((await read(m.address, precisionAbi, "phase")) !== 3) return;
  if (DRY) return log(`would publish the pot of "${m.title}"`);
  zama ??= new ZamaSDK(createConfig({ chains: [{ ...bscFhe, network: RPC }], publicClient: chain, walletClient: wallet, relayers: { [bscFhe.id]: node() }, storage: new MemoryStorage() }));
  const r = await zama.decryption.decryptPublicValues(await read(m.address, precisionAbi, "resultHandles"));
  await send(`publish the pot of "${m.title}"`, m.address, precisionAbi, "publish", [r.abiEncodedClearValues, r.decryptionProof]);
}

async function settle(m, now) {
  if (m.players === 0) return; // nobody to pay
  if (m.phase === 2 || m.phase === 3) return count(m);
  if (m.phase !== 1 || now < m.config.answerAt) return;
  if (now > m.config.resolveBy) return send(`refund "${m.title}", which got no answer`, m.address, precisionAbi, "refund");
  if (m.config.source === 2) {
    const round = await roundAt(m.config.from, m.config.answerAt);
    if (round === null) return log(`"${m.title}" is waiting for Chainlink's next price`);
    await send(`bring in the price for "${m.title}"`, m.address, precisionAbi, "answerFromFeed", [round]);
  } else if (m.config.source === 0 && ORACLES.some((o) => same(o, m.config.from))) await oracleStep(m, now);
  if (!DRY) await count(m);
}

async function load(address) {
  const [config, creator, phase, joins] = await Promise.all(["config", "creator", "phase", "joinTimes"].map((f) => read(address, precisionAbi, f)));
  let j = {};
  try { j = JSON.parse(config.metadata) ?? {}; } catch { /* plain text */ }
  const recipe = ours.has(creator.toLowerCase()) && typeof j.recipe === "string" ? j.recipe : null;
  return { address, config, phase, players: joins.length, title: String(j.title ?? config.metadata), recipe, day: j.day, source: SOURCES.find((s) => s.id === recipe && !s.feed) };
}

async function round() {
  let failed = 0;
  forget();
  const tried = async (what, work) => { try { await work(); } catch (e) { failed++; log(`FAILED ${what}: ${e.shortMessage ?? e.message}`); } };
  const now = DRY && typeof flag("at") === "string" ? Date.parse(flag("at")) / 1000 : Number((await chain.getBlock()).timestamp);
  const pages = await Promise.all(FACTORIES.map((f) => read(f, precisionFactoryAbi, "getMarkets", [0n, BigInt(LOOK_BACK)])));
  const [markets, ...older] = await Promise.all(pages.map((page) => Promise.all(page.map(load))));
  // One at a time: they share a wallet.
  for (const m of [...markets, ...older.flat()]) await tried(m.title, () => settle(m, now));
  for (const s of list) {
    if (!DRY && (await chain.getBalance({ address: account.address })) < KEEP) { log("too little BNB to open more; what's left is for settling"); break; }
    await tried(`open ${s.id}`, () => open(s, markets, now));
  }
  if (account) log(`round done, ${Number(formatUnits(await chain.getBalance({ address: account.address }), 18)).toFixed(5)} BNB left`);
  return failed;
}

const every = Number(flag("every"));
if (every > 0 && flag("every") !== true) {
  const end = typeof flag("for") === "string" ? Date.now() + Number(flag("for")) * 60_000 : Infinity;
  for (;;) {
    const failed = await round().catch((e) => { log(`FAILED round: ${e.shortMessage ?? e.message}`); return 1; });
    if (Date.now() + every * 60_000 > end) process.exit(failed ? 1 : 0);
    await new Promise((ok) => setTimeout(ok, every * 60_000));
  }
}
process.exit((await round()) ? 1 : 0);
