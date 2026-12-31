// Sends a simulated crowd into an open market on BNB testnet: real wallets, real
// encryption, random answers. It's a load test, not real demand; say so wherever
// its numbers are shown.
//
//   FUNDER_KEY=0x… MARKET=0x… LEDGER=/private/path.json WAVES=5,5 node e2e/crowd.mjs
//
// CHECK=1 sends nothing: it has each wallet decrypt its own position, compares it
// with what that wallet bet, and once the market has closed does the same for the
// published totals.
//
// The first wave starts at once, or with WAIT=1 after the next update. Each later one waits for the sponsor to press
// "Update analytics", so every wave becomes a point on their graph. LEDGER keeps
// the test wallets' keys and what each really bet, to compare with the totals the
// contract publishes. Keep it out of the repository.
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { createPublicClient, createWalletClient, formatEther, http, parseAbi, parseEther } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { bscTestnet } from "viem/chains";
import { ZamaSDK, MemoryStorage } from "@zama-fhe/sdk";
import { createConfig } from "@zama-fhe/sdk/viem";
import { node } from "@zama-fhe/sdk/node";
import { bscTestnet as bscFhe } from "@zama-fhe/sdk/chains";

const RPC = process.env.RPC ?? "https://bsc-testnet-rpc.publicnode.com";
const transport = http(RPC, { retryCount: 5, retryDelay: 500 });
const chain = createPublicClient({ chain: bscTestnet, transport, pollingInterval: 1000 });
const { MARKET: market, LEDGER: file } = process.env;
const waves = (process.env.WAVES ?? "").split(",").filter(Boolean).map(Number);
const GAS = parseEther(process.env.GAS_EACH ?? "0.0006");
const U = 1_000_000n;
const t0 = Date.now();
const log = (s) => console.log(`${((Date.now() - t0) / 1000).toFixed(0).padStart(4)}s  ${s}`);

const abi = parseAbi([
  "function phase() view returns (uint8)", "function options() view returns (string[])", "function minStake() view returns (uint64)",
  "function token() view returns (address)", "function walletCount() view returns (uint256)",
  "struct Round { uint40 at; bytes32 participants; bytes32[] totals; bytes32[] backers; bytes32[] atLeast; }",
  "function positionOf(address) view returns (bytes32[] stakes, bytes32 total)", "function resultsPublished() view returns (bool)",
  "function results() view returns (uint32 participants, uint64[] totals, uint32[] backers)",
  "function rounds() view returns (Round[])",
  "function back(bytes32 option, bytes32 amount, bytes proof)",
]);
const tokenAbi = parseAbi([
  "function underlying() view returns (address)", "function rate() view returns (uint256)", "function setOperator(address,uint48)",
  "function wrap(address,uint256)", "function mint(address,uint256)", "function approve(address,uint256) returns (bool)",
  "function allowance(address,address) view returns (uint256)", "function isOperator(address,address) view returns (bool)",
]);

const ledger = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : { market, wallets: [] };
if (ledger.market !== market) throw new Error("this ledger belongs to another market");
const save = () => { writeFileSync(`${file}.tmp`, JSON.stringify(ledger, null, 1), { mode: 0o600 }); renameSync(`${file}.tmp`, file); };

const wallet = (key) => createWalletClient({ account: privateKeyToAccount(key), chain: bscTestnet, transport });
const funder = wallet(process.env.FUNDER_KEY);
const read = (functionName, args = []) => chain.readContract({ address: market, abi, functionName, args });
const done = async (hash) => {
  const r = await chain.waitForTransactionReceipt({ hash, timeout: 120_000 });
  if (r.status !== "success") throw new Error(`reverted: ${hash}`);
  return r;
};
const [options, minStake, token] = await Promise.all([read("options"), read("minStake"), read("token")]);
const [underlying, rate] = await Promise.all(["underlying", "rate"].map((functionName) => chain.readContract({ address: token, abi: tokenAbi, functionName })));

const between = (a, b) => a + Math.random() * (b - a);
const pick = (weights) => { let r = Math.random() * weights.reduce((a, b) => a + b, 0); return weights.findIndex((w) => (r -= w) < 0); };

/** Mostly ordinary bets from 10 to 1,000 USDC, leaning towards small ones. Some must count for nothing. */
function invent(weights, ordinary) {
  const option = pick(weights);
  const usual = BigInt(Math.round(Math.exp(between(Math.log(10), Math.log(1000))))) * U;
  const odd = ordinary ? 1 : Math.random();
  if (odd < 0.04) return { option, amount: minStake - 1n, funds: 1000n * U, counts: false, why: "under the minimum" };
  if (odd < 0.08) return { option, amount: 900n * U, funds: 100n * U, counts: false, why: "more than they have" };
  if (odd < 0.11) return { option: options.length + 3, amount: usual, funds: 1000n * U, counts: false, why: "an option that doesn't exist" };
  return { option, amount: usual < minStake ? minStake : usual, funds: 1000n * U, counts: true };
}

const zama = (w) => new ZamaSDK(createConfig({ chains: [{ ...bscFhe, network: RPC }], publicClient: chain, walletClient: w, relayers: { [bscFhe.id]: node() }, storage: new MemoryStorage() }));

async function check() {
  const placed = ledger.wallets.filter((e) => e.hash);
  const queue = [...placed];
  let right = 0;
  await Promise.all(Array.from({ length: 4 }, async () => {
    for (let e; (e = queue.shift()); ) {
      const w = wallet(e.key), sdk = zama(w);
      try {
        const [stakes] = await read("positionOf", [w.account.address]);
        const real = stakes.filter((h) => BigInt(h) !== 0n);
        const out = real.length ? await sdk.decryption.decryptValues(real.map((encryptedValue) => ({ encryptedValue, contractAddress: market }))) : {};
        const got = stakes.map((h) => BigInt(out[h] ?? 0n));
        const ok = got.every((v, k) => v === (e.counts && k === e.option ? BigInt(e.amount) : 0n));
        if (ok) right++; else log(`MISMATCH ${w.account.address}: bet ${e.amount} on ${e.option}, holds ${got}`);
      } finally { sdk.terminate?.(); }
    }
  }));
  log(`${right} of ${placed.length} positions decrypt to exactly what was bet; ${placed.filter((e) => !e.counts).length} of them were bad bets that rightly count for nothing`);
  const mine = options.map((_, k) => placed.filter((e) => e.counts && e.option === k));
  const sums = mine.map((l) => l.reduce((a, e) => a + BigInt(e.amount), 0n));
  const open = !(await read("resultsPublished"));
  const [people, totals, backers] = open ? [] : await read("results");
  if (!open) log(`${people} counted backers, ${mine.flat().length} of them from this test`);
  options.forEach((o, k) => log(`${o}: this test ${sums[k] / U} USDC from ${mine[k].length}${open ? "" : `; published ${totals[k] / U} USDC from ${backers[k]}; everyone else ${(totals[k] - sums[k]) / U} USDC from ${backers[k] - mine[k].length}`}`));
  if (!open && options.some((_, k) => totals[k] < sums[k] || backers[k] < mine[k].length)) throw new Error("published totals are smaller than what this test bet");
  if (right !== placed.length) throw new Error("some positions are wrong");
}

async function bet(entry) {
  const w = wallet(entry.key);
  const until = Math.floor(Date.now() / 1000) + 3600;
  if (!(await chain.readContract({ address: token, abi: tokenAbi, functionName: "isOperator", args: [w.account.address, market] }))) {
    await done(await w.writeContract({ address: token, abi: tokenAbi, functionName: "setOperator", args: [market, until] }));
  }
  const sdk = zama(w);
  try {
    const e = await sdk.encrypt({
      values: [{ type: "euint8", value: BigInt(entry.option) }, { type: "euint64", value: BigInt(entry.amount) }],
      contractAddress: market, userAddress: w.account.address,
    });
    const call = { account: w.account, address: market, abi, functionName: "back", args: [e.encryptedValues[0], e.encryptedValues[1], e.inputProof] };
    const gas = ((await chain.estimateContractGas(call)) * 12n) / 10n;
    const hash = await w.writeContract({ ...call, gas });
    const r = await done(hash);
    Object.assign(entry, { hash, gas: Number(r.gasUsed) });
    save();
  } finally { sdk.terminate?.(); }
}

/** One dropped request shouldn't end a long run. */
async function again(step) {
  for (let attempt = 1; ; attempt++) {
    try { return await step(); } catch (err) {
      if (attempt === 3) throw err;
      await new Promise((r) => setTimeout(r, 4000 * attempt));
    }
  }
}

/** Waits until the funder can pay for a whole wave, so none stops half way. */
async function affordable(size) {
  const need = (GAS + parseEther("0.00005")) * BigInt(size) + parseEther("0.0001");
  const held = () => chain.getBalance({ address: funder.account.address });
  if ((await again(held)) >= need) return;
  log(`a wave of ${size} needs ${formatEther(need)} BNB; waiting for it to reach ${funder.account.address}`);
  while ((await held().catch(() => 0n)) < need) await new Promise((r) => setTimeout(r, 5000));
}

async function fund(entries) {
  const total = entries.reduce((a, e) => a + BigInt(e.funds), 0n) * rate;
  await done(await funder.writeContract({ address: underlying, abi: tokenAbi, functionName: "mint", args: [funder.account.address, total] }));
  await done(await funder.writeContract({ address: underlying, abi: tokenAbi, functionName: "approve", args: [token, total] }));
  for (const e of entries) {
    const to = privateKeyToAccount(e.key).address;
    await again(async () => {
      if ((await chain.getBalance({ address: to })) < GAS) await done(await funder.sendTransaction({ to, value: GAS }));
    });
    await again(async () => done(await funder.writeContract({ address: token, abi: tokenAbi, functionName: "wrap", args: [to, BigInt(e.funds) * rate] })));
    e.funded = true;
    save();
  }
}

async function wave(size, n) {
  // Opinion drifts from wave to wave, as it would in a real crowd.
  ledger.weights = (ledger.weights ?? options.map(() => between(0.5, 1.5))).map((w) => Math.max(0.15, w * Math.exp(between(-0.5, 0.5))));
  const spare = (process.env.REUSE ? JSON.parse(readFileSync(process.env.REUSE, "utf8")) : []).filter((k) => !ledger.wallets.some((e) => e.key === k));
  const fresh = Array.from({ length: size }, (_, i) => {
    // A reused wallet may hold money already, so it only makes ordinary bets.
    const b = invent(ledger.weights, i < spare.length);
    return { key: spare[i] ?? generatePrivateKey(), wave: n, option: b.option, amount: String(b.amount), funds: String(b.funds), counts: b.counts, why: b.why };
  });
  ledger.wallets.push(...fresh);
  save();
  await fund(fresh);
  const queue = [...fresh];
  let failed = 0;
  // A few at a time, to go easy on Zama's testnet and the public node.
  await Promise.all(Array.from({ length: 4 }, async () => {
    for (let e; (e = queue.shift()); ) {
      for (let attempt = 1; ; attempt++) {
        try { await bet(e); break; } catch (err) {
          if (e.hash || attempt === 3) { failed++; e.failed = String(err.shortMessage ?? err.message).slice(0, 200); save(); log(`one wallet gave up: ${e.failed}`); break; }
          await new Promise((r) => setTimeout(r, 4000 * attempt));
        }
      }
    }
  }));
  const placed = fresh.filter((e) => e.hash);
  log(`wave ${n}: ${placed.length} bets on-chain (${placed.filter((e) => !e.counts).length} made to be refused), ${failed} failed, average gas ${Math.round(placed.reduce((a, e) => a + e.gas, 0) / (placed.length || 1)).toLocaleString("en-US")}`);
}

if (process.env.CHECK) { await check(); process.exit(0); }
log(`${options.length} options; funder has ${formatEther(await chain.getBalance({ address: funder.account.address }))} BNB`);
for (const [i, size] of waves.entries()) {
  const n = 1 + Math.max(0, ...ledger.wallets.map((e) => e.wave));
  if (i > 0 || process.env.WAIT) {
    const seen = (await read("rounds")).length;
    log("waiting for the sponsor to update their analytics");
    while ((await read("rounds").catch(() => [])).length <= seen) await new Promise((r) => setTimeout(r, 5000));
  }
  await affordable(size);
  if ((await read("phase")) !== 0) throw new Error("the market is no longer open");
  await wave(size, n);
}
log(`market now has ${await read("walletCount")} wallets; funder has ${formatEther(await chain.getBalance({ address: funder.account.address }))} BNB`);
process.exit(0);
