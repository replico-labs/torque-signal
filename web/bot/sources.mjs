// What the bot measures, in the site's six groups.
//
// Most entries ask about one UTC day, given as a string like "2027-01-03":
//
//   every   1 = a new one each day, 7 = each week, on `weekday` (0 is Sunday)
//   closes  hours from the start of the day to the last prediction. Zero or
//           less, so nobody can watch the number form
//   ready   hours from the start of the day until the source has published it
//   cutoff  how far off earns nothing: a percentage of the answer, or with
//           `points: true` a distance in the answer's own units
//   skip    days not to ask about
//   feed    a Chainlink feed on this chain. It settles without the oracle
//   read    otherwise: the day's number, or null if it isn't out yet
//
// Football works the same way, with a match in place of a day (see `plan`).
//
// Only use sources that keep their history, so that anyone can check later,
// and that allow programs to read them.
import { createPublicClient, http, parseAbi } from "viem";
import { bsc } from "viem/chains";

export const HOUR = 3600, DAY = 86400;
const secs = (d) => Date.parse(`${d}T00:00:00Z`) / 1000;
const iso = (t) => new Date(t * 1000).toISOString().slice(0, 10);
const nice = (d) => new Date(`${d}T00:00:00Z`).toLocaleDateString("en-US", { month: "long", day: "numeric", timeZone: "UTC" });

/*//////////////////////////////////////////////////////////////
                              READING
//////////////////////////////////////////////////////////////*/

const seen = new Map(); // one download per address and round
export const forget = () => seen.clear();
const busy = new Map(); // one request at a time per website

async function get(url) {
  for (let attempt = 1; ; attempt++) {
    const r = await fetch(url, { headers: { "user-agent": "prediction-bot/1.0" }, signal: AbortSignal.timeout(60_000) });
    if (r.ok) return r.text();
    if (r.status === 404) return null; // not published yet
    // Busy, or too many requests from this address: wait and ask again.
    if (attempt === 4 || (r.status !== 429 && r.status < 500)) throw new Error(`${new URL(url).hostname} answered ${r.status}`);
    await new Promise((ok) => setTimeout(ok, Math.min(Number(r.headers.get("retry-after")) || 2 ** attempt, 20) * 1000));
  }
}
function text(url) {
  if (!seen.has(url)) {
    const { hostname } = new URL(url);
    const mine = (busy.get(hostname) ?? Promise.resolve()).then(() => get(url));
    busy.set(hostname, mine.catch(() => {}));
    seen.set(url, mine);
  }
  return seen.get(url);
}
const json = async (url) => { const t = await text(url); return t === null ? null : JSON.parse(t); };
/** The value for the start of day `d` in a list of [unix seconds, value]. */
const on = (rows, d) => rows?.find(([t]) => Number(t) === secs(d))?.[1] ?? null;
const per = (v, n) => (v === null ? null : v / n);

/*//////////////////////////////////////////////////////////////
                               CRYPTO
//////////////////////////////////////////////////////////////*/

const coin = (id, name, every, weekday, decimals, cutoff, feed) => ({
  id, group: "crypto", every, weekday, closes: -6, ready: 0, unit: "USD", decimals, cutoff, feed,
  title: (day) => `What will ${name} cost at the start of ${day}?`,
  details: "The first Chainlink price on BNB testnet at or after 00:00 UTC. It can differ a little from the real market.",
});
const chainTvl = (id, name, slug, weekday) => ({
  id, group: "crypto", every: 7, weekday, closes: -24, ready: 3, unit: "billion USD", decimals: 3, cutoff: 5,
  title: (day) => `How much will be locked on ${name} on ${day}?`,
  details: `Total value locked (TVL) on ${name} as DefiLlama records it for 00:00 UTC that day.`,
  link: `https://defillama.com/chain/${slug.toLowerCase()}`,
  url: () => `https://api.llama.fi/v2/historicalChainTvl/${slug}`,
  read: async (url, d) => per(on((await json(url))?.map((x) => [x.date, x.tvl]), d), 1e9),
});
const appTvl = (id, name, weekday) => ({
  id: `${id}-tvl`, group: "crypto", every: 7, weekday, closes: -24, ready: 3, unit: "billion USD", decimals: 3, cutoff: 6,
  title: (day) => `How much will be locked in ${name} on ${day}?`,
  details: `Total value locked (TVL) in ${name} across every chain, as DefiLlama records it for 00:00 UTC that day.`,
  link: `https://defillama.com/protocol/${id}`,
  url: () => `https://api.llama.fi/protocol/${id}`,
  read: async (url, d) => per(on((await json(url))?.tvl?.map((x) => [x.date, x.totalLiquidityUSD]), d), 1e9),
});
const volume = (id, where, path, page, weekday) => ({
  id, group: "crypto", every: 7, weekday, closes: 0, ready: 36, unit: "billion USD", decimals: 3, cutoff: 50,
  title: (day) => `How much will trade on ${where} on ${day}?`,
  details: "Trading volume on decentralised exchanges that day, UTC, as DefiLlama records it.",
  link: `https://defillama.com/dexs${page}`,
  url: () => `https://api.llama.fi/overview/dexs${path}?excludeTotalDataChart=false&excludeTotalDataChartBreakdown=true`,
  read: async (url, d) => per(on((await json(url))?.totalDataChart, d), 1e9),
});
const fees = (id, slug, name, weekday) => ({
  id, group: "crypto", every: 7, weekday, closes: 0, ready: 36, unit: "million USD", decimals: 3, cutoff: 50,
  title: (day) => `How much will ${name} earn in fees on ${day}?`,
  details: `All fees paid on ${name} that day, UTC, across every chain, as DefiLlama records them.`,
  link: `https://defillama.com/fees/${slug}`,
  url: () => `https://api.llama.fi/summary/fees/${slug}?dataType=dailyFees`,
  read: async (url, d) => per(on((await json(url))?.totalDataChart, d), 1e6),
});

/*//////////////////////////////////////////////////////////////
                               STOCKS
//////////////////////////////////////////////////////////////*/

const mainnet = createPublicClient({ chain: bsc, transport: http(process.env.BSC_RPC || "https://bsc-rpc.publicnode.com", { retryCount: 6, retryDelay: 800 }) });
const feedAbi = parseAbi(["function latestRoundData() view returns (uint80,int256,uint256,uint256,uint80)", "function getRoundData(uint80) view returns (uint80,int256,uint256,uint256,uint80)"]);

/** The newest round updated before `t`. Steps back in doubling jumps, then halves the gap. */
async function roundBefore(address, t) {
  const at = (args) => mainnet.readContract({ address, abi: feedAbi, functionName: "getRoundData", args: [args] });
  const latest = await mainnet.readContract({ address, abi: feedAbi, functionName: "latestRoundData" });
  if (Number(latest[3]) < t) return latest;
  const first = ((latest[0] >> 64n) << 64n) + 1n;
  let after = latest[0], before = latest[0];
  for (let jump = 1n; ; jump *= 2n) {
    before = latest[0] - jump < first ? first : latest[0] - jump;
    if (Number((await at(before))[3]) < t) break;
    if (before === first) return null;
    after = before;
  }
  while (after - before > 1n) {
    const mid = (after + before) / 2n;
    if (Number((await at(mid))[3]) < t) before = mid; else after = mid;
  }
  return at(before);
}
// US exchanges are shut on these days, so the "close" would already be known.
const SHUT = new Set(["2027-01-01", "2027-01-18", "2027-02-15", "2027-03-26", "2027-05-31", "2027-06-18", "2027-07-05", "2027-09-06", "2027-11-25", "2027-12-24"]);
const stock = (id, name, weekday, feed) => ({
  id, group: "stocks", skip: (d) => SHUT.has(d), every: 7, weekday, closes: 0, ready: 23, unit: "USD", decimals: 2, cutoff: 5,
  title: (day) => `What will ${name} stock close at on ${day}?`,
  details: "The last Chainlink price on BNB Chain mainnet before 21:00 UTC that day. It can be up to half a percent from the exchange's own close. If the exchange is shut, it's the last price before that.",
  link: `https://bscscan.com/address/${feed}#readContract`,
  url: () => `https://bscscan.com/address/${feed}#readContract`,
  read: async (_, d) => {
    const t = secs(d) + 21 * HOUR;
    if (Date.now() / 1000 < t) return null;
    const r = await roundBefore(feed, t);
    if (!r || t - Number(r[3]) > 5 * DAY) throw new Error(`${id}'s feed has stopped`);
    return Number(r[1]) / 1e8;
  },
});

/*//////////////////////////////////////////////////////////////
                                 FX
//////////////////////////////////////////////////////////////*/

/** Asks how much of the currency a dollar buys or, `turned`, how many dollars one of it buys. */
const rate = (id, code, words, weekday, decimals, cutoff, turned = false) => ({
  id, group: "fx", every: 7, weekday, closes: -24, ready: 12, unit: turned ? "USD" : code.toUpperCase(), decimals, cutoff,
  title: (day) => (turned ? `How many US dollars will one ${words} buy on ${day}?` : `How many ${words} will one US dollar buy on ${day}?`),
  details: "The rate dated that day in the open currency-api dataset. Banks and street traders quote other rates.",
  link: "https://github.com/fawazahmed0/exchange-api",
  url: (d) => `https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@${d}/v1/currencies/usd.min.json`,
  read: async (url) => { const v = (await json(url))?.usd?.[code]; return v ? (turned ? 1 / v : v) : null; },
});

/*//////////////////////////////////////////////////////////////
                              WEATHER
//////////////////////////////////////////////////////////////*/

/** Predictions can't be negative, so places that freeze are asked about in °F. */
const heat = (id, name, lat, lon, weekday, cutoff, unit = "°C") => ({
  id, group: "weather", every: 7, weekday, closes: -24, ready: 72, unit, decimals: 1, cutoff, points: true,
  title: (day) => `How hot will ${name} get on ${day}?`,
  details: `The day's highest temperature in ${unit}, local time, in Open-Meteo's weather archive for ${name} (${lat}, ${lon}).`,
  link: "https://open-meteo.com/en/docs/historical-weather-api",
  url: (d) => `https://archive-api.open-meteo.com/v1/archive?latitude=${lat}&longitude=${lon}&start_date=${d}&end_date=${d}&daily=temperature_2m_max&timezone=auto${unit === "°F" ? "&temperature_unit=fahrenheit" : ""}`,
  read: async (url) => (await json(url))?.daily?.temperature_2m_max?.[0] ?? null,
});
const quakes = {
  id: "quakes", group: "weather", every: 7, weekday: 1, closes: 0, ready: 48, unit: "earthquakes", decimals: 0, cutoff: 60,
  title: (day) => `How many earthquakes of 4.5 or stronger on ${day}?`,
  details: "Worldwide that day, UTC, in the US Geological Survey's catalogue.",
  link: "https://earthquake.usgs.gov/earthquakes/search/",
  url: (d) => `https://earthquake.usgs.gov/fdsnws/event/1/query?format=geojson&starttime=${d}&endtime=${iso(secs(d) + DAY)}&minmagnitude=4.5`,
  read: async (url) => (await json(url))?.metadata?.count ?? null,
};

/*//////////////////////////////////////////////////////////////
                                TECH
//////////////////////////////////////////////////////////////*/

const npm = (id, what, weekday, whole = false) => ({
  id, group: "tech", every: 7, weekday, closes: 0, ready: 40, unit: whole ? "downloads" : "million downloads", decimals: whole ? 0 : 3, cutoff: 40,
  title: (day) => `How many times will ${id} be downloaded on ${day}?`,
  details: `npm downloads that day of ${id}, ${what}.`,
  link: `https://www.npmjs.com/package/${id}`,
  url: (d) => `https://api.npmjs.org/downloads/point/${d}/${id}`,
  read: async (url) => per((await json(url))?.downloads || null, whole ? 1 : 1e6), // npm says 0 until the day is counted
});

/*//////////////////////////////////////////////////////////////
                               SPORTS
//////////////////////////////////////////////////////////////*/

const FOOTBALL = "https://football-data.co.uk";
const LEAGUES = { E0: "Premier League", SP1: "La Liga", I1: "Serie A", D1: "Bundesliga" };
// One match a day from each league, and only if one of these is playing.
const BIG = {
  Arsenal: 3, Liverpool: 3, "Man City": 3, "Man United": 3, Chelsea: 3, Tottenham: 2, Newcastle: 1, "Aston Villa": 1,
  "Real Madrid": 4, Barcelona: 4, "Ath Madrid": 2, Inter: 3, Milan: 3, Juventus: 3, Napoli: 2, Roma: 1, "Bayern Munich": 4, Dortmund: 3, Leverkusen: 2,
};
const NAMES = { "Man United": "Manchester United", "Man City": "Manchester City", "Ath Madrid": "Atlético Madrid", "Ath Bilbao": "Athletic Bilbao", "Nott'm Forest": "Nottingham Forest", "M'gladbach": "Mönchengladbach", "Ein Frankfurt": "Eintracht Frankfurt", "La Coruna": "Deportivo La Coruña", Espanol: "Espanyol", Sociedad: "Real Sociedad", Vallecano: "Rayo Vallecano", Milan: "AC Milan", Inter: "Inter Milan" };
const club = (n) => NAMES[n] ?? n;

async function table(url) {
  const [head, ...rows] = ((await text(url)) ?? "").replace(/^\uFEFF/, "").trim().split(/\r?\n/).map((l) => l.split(","));
  return rows.map((r) => Object.fromEntries(head.map((h, i) => [h, r[i]])));
}
/** Kick-off is given in British time. */
function kickoff(date, time) {
  const [d, m, y] = date.split("/");
  const guess = Date.parse(`${y}-${m}-${d}T${time || "15:00"}:00Z`);
  const there = new Date(new Date(guess).toLocaleString("en-US", { timeZone: "Europe/London" }) + " UTC").getTime();
  return (guess - (there - guess)) / 1000;
}
/** Seasons start in July: a match in January 2027 is in "2627". */
const season = (date) => { const [, m, y] = date.split("/").map(Number); const a = (m >= 7 ? y : y - 1) % 100; return `${a}${(a + 1) % 100}`.padStart(4, "0"); };

const football = (id, what, unit, cutoff, count) => ({
  id, group: "sports", unit, decimals: 1, cutoff, points: true,
  /** Matches people can still predict, as listed a few days ahead. */
  plan: async (now) => {
    const best = new Map();
    for (const r of await table(`${FOOTBALL}/fixtures.csv`)) {
      if (!LEAGUES[r.Div]) continue;
      const size = (BIG[r.HomeTeam] ?? 0) + (BIG[r.AwayTeam] ?? 0), k = `${r.Div} ${r.Date}`;
      if (size > (best.get(k)?.size ?? 0)) best.set(k, { ...r, size });
    }
    return [...best.values()].map((r) => ({ r, at: kickoff(r.Date, r.Time) })).filter(({ at }) => at >= now + 6 * HOUR).map(({ r, at }) => ({
      key: [r.Div, r.Date, r.HomeTeam, r.AwayTeam].join("|"),
      title: `How many ${what} in ${club(r.HomeTeam)} v ${club(r.AwayTeam)}?`,
      details: `${LEAGUES[r.Div]}, ${nice(iso(at))}. Both teams added together, as football-data.co.uk records them. If the match is called off, everyone is refunded.`,
      closesAt: at, answerAt: at + 30 * HOUR,
    }));
  },
  link: `${FOOTBALL}/data.php`,
  url: (key) => { const [div, date] = key.split("|"); return `${FOOTBALL}/mmz4281/${season(date)}/${div}.csv`; },
  read: async (url, key) => {
    const [, date, home, away] = key.split("|");
    const r = (await table(url)).find((x) => x.Date === date && x.HomeTeam === home && x.AwayTeam === away);
    const v = r ? count(r) : NaN;
    return Number.isFinite(v) ? v : null;
  },
  /** Finished matches, for --check. */
  past: async (now) => {
    const d = new Date(now * 1000), date = `${String(d.getUTCDate()).padStart(2, "0")}/${String(d.getUTCMonth() + 1).padStart(2, "0")}/${d.getUTCFullYear()}`;
    return (await table(`${FOOTBALL}/mmz4281/${season(date)}/E0.csv`)).slice(-5).map((r) => [r.Div, r.Date, r.HomeTeam, r.AwayTeam].join("|"));
  },
});
const both = (a, b) => (r) => (r[a] && r[b] ? Number(r[a]) + Number(r[b]) : NaN);

/*//////////////////////////////////////////////////////////////
                              THE LIST
//////////////////////////////////////////////////////////////*/

const SUN = 0, MON = 1, TUE = 2, WED = 3, THU = 4, FRI = 5, SAT = 6;

export const SOURCES = [
  coin("bnb", "BNB", 1, null, 2, 5, "0x2514895c72f50D8bd4B4F9b1110F0D6bD2c97526"),
  coin("btc", "Bitcoin", 1, null, 0, 5, "0x5741306c21795FdCBb9b265Ea0255F499DFe515C"),
  coin("eth", "Ether", 1, null, 2, 6, "0x143db3CEEfbdfe5631aDD3E50f7614B6ba708BA7"),
  coin("xrp", "XRP", 7, MON, 4, 8, "0x4046332373C24Aed1dC8bAd489A04E187833B28d"),
  coin("doge", "Dogecoin", 7, TUE, 5, 8, "0x963D5e7f285Cc84ed566C486c3c1bC911291be38"),
  coin("ada", "Cardano (ADA)", 7, WED, 4, 8, "0x5e66a1775BbC249b5D51C13d29245522582E671C"),
  coin("link", "Chainlink (LINK)", 7, THU, 3, 8, "0x1B329402Cb1825C6F30A0d92aB9E2862BE47333f"),
  coin("ltc", "Litecoin", 7, FRI, 2, 8, "0x9Dcf949BCA2F4A8a62350E0065d18902eE87Dca3"),
  coin("dot", "Polkadot (DOT)", 7, SAT, 4, 8, "0xEA8731FD0685DB8AeAde9EcAE90C4fdf1d8164ed"),
  coin("cake", "PancakeSwap (CAKE)", 7, SUN, 4, 8, "0x81faeDDfeBc2F8Ac524327d70Cf913001732224C"),
  {
    ...coin("sol", "Solana (SOL)", 1, null, 2, 6), ready: 1,
    details: "The price DefiLlama records for 00:00 UTC that day.",
    link: "https://defillama.com/chain/solana",
    url: (d) => `https://coins.llama.fi/prices/historical/${secs(d)}/coingecko:solana`,
    read: async (url) => (await json(url))?.coins?.["coingecko:solana"]?.price ?? null,
  },
  chainTvl("bsc-tvl", "BNB Chain", "BSC", SUN),
  chainTvl("eth-tvl", "Ethereum", "Ethereum", MON),
  chainTvl("sol-tvl", "Solana", "Solana", TUE),
  chainTvl("base-tvl", "Base", "Base", WED),
  chainTvl("tron-tvl", "Tron", "Tron", THU),
  appTvl("aave", "Aave", FRI),
  appTvl("lido", "Lido", SAT),
  volume("bsc-dex", "BNB Chain's exchanges", "/BSC", "/chains/bsc", MON),
  volume("sol-dex", "Solana's exchanges", "/Solana", "/chains/solana", WED),
  volume("all-dex", "every decentralised exchange together", "", "", FRI),
  fees("cake-fees", "pancakeswap", "PancakeSwap", TUE),
  fees("uni-fees", "uniswap", "Uniswap", THU),

  // Chainlink on BNB Chain mainnet, on trading days.
  stock("aapl", "Apple", MON, "0xb7Ed5bE7977d61E83534230f3256C021e0fae0B6"),
  stock("nvda", "Nvidia", TUE, "0xea5c2Cbb5cD57daC24E26180b19a929F3E9699B8"),
  stock("tsla", "Tesla", WED, "0xEEA2ae9c074E87596A85ABE698B2Afebc9B57893"),
  stock("msft", "Microsoft", THU, "0x5D209cE1fBABeAA8E6f9De4514A74FFB4b34560F"),
  stock("amzn", "Amazon", FRI, "0x51d08ca89d3e8c12535BA8AEd33cDf2557ab5b2a"),
  stock("googl", "Google (Alphabet)", MON, "0xeDA73F8acb669274B15A977Cb0cdA57a84F18c2a"),
  stock("meta", "Meta", WED, "0xfc76E9445952A3C31369dFd26edfdfb9713DF5Bb"),
  stock("coin", "Coinbase", FRI, "0x2d1AB79D059e21aE519d88F978cAF39d74E31AEB"),

  rate("naira", "ngn", "naira", FRI, 2, 1),
  rate("cedi", "ghs", "Ghanaian cedis", MON, 3, 1.5),
  rate("kes", "kes", "Kenyan shillings", TUE, 2, 1),
  rate("rand", "zar", "South African rand", WED, 3, 2),
  rate("egp", "egp", "Egyptian pounds", THU, 2, 1.5),
  rate("eur", "eur", "euro", TUE, 4, 1.5, true),
  rate("gbp", "gbp", "British pound", WED, 4, 1.5, true),
  rate("jpy", "jpy", "Japanese yen", THU, 2, 1.5),
  rate("inr", "inr", "Indian rupees", FRI, 2, 1),
  rate("brl", "brl", "Brazilian reais", MON, 3, 2),

  heat("lagos", "Lagos", 6.45, 3.39, FRI, 2),
  heat("nairobi", "Nairobi", -1.29, 36.82, SAT, 4),
  heat("cairo", "Cairo", 30.04, 31.24, SUN, 5),
  heat("joburg", "Johannesburg", -26.2, 28.05, MON, 6),
  heat("london", "London", 51.51, -0.13, TUE, 6),
  heat("dubai", "Dubai", 25.2, 55.27, WED, 4),
  heat("newyork", "New York", 40.71, -74.01, THU, 15, "°F"),
  heat("sydney", "Sydney", -33.87, 151.21, SAT, 8),
  quakes,

  npm("viem", "a popular library for building crypto apps", SAT, true),
  npm("react", "the web's most used interface library", MON),
  npm("typescript", "Microsoft's programming language", WED),
  npm("openai", "OpenAI's developer library", FRI),

  football("goals", "goals", "goals", 4, both("FTHG", "FTAG")),
  football("corners", "corners", "corners", 8, both("HC", "AC")),
  football("yellows", "yellow cards", "yellow cards", 5, both("HY", "AY")),
];

/*//////////////////////////////////////////////////////////////
                           FOR THE BOT
//////////////////////////////////////////////////////////////*/

/** The predictions a source should have open now: { key, title, details, closesAt, answerAt }. */
export async function plan(s, now, wait = 6 * HOUR) {
  if (s.plan) return s.plan(now);
  for (let t = Math.floor(now / DAY) * DAY; ; t += DAY) {
    if (s.every === 7 && new Date(t * 1000).getUTCDay() !== s.weekday) continue;
    if (t + s.closes * HOUR < now + wait) continue;
    if (s.skip?.(iso(t))) continue;
    return [{ key: iso(t), title: s.title(nice(iso(t))), details: s.details, closesAt: t + s.closes * HOUR, answerAt: t + s.ready * HOUR }];
  }
}

/** Recent keys whose answers should be out, for --check. */
export const recent = async (s, now) => (s.past ? s.past(now) : Array.from({ length: 4 }, (_, i) => iso(Math.floor((now - s.ready * HOUR) / DAY) * DAY - i * DAY)).reverse());

/** The answer in the market's own whole units, or null if it isn't out yet. */
export async function measure(s, key) {
  const v = await s.read(s.url(key), key);
  if (v === null || v === undefined) return null;
  if (!Number.isFinite(v) || v < 0) throw new Error(`${s.id} gave ${v}, which can't be an answer`);
  return BigInt(Math.round(v * 10 ** s.decimals));
}
