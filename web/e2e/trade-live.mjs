// Sells a prediction on BNB testnet with real encryption: one offer that misses
// and one that matches. Every figure is decrypted and checked. About 8 minutes.
//
//   FUNDER_KEY=0x… KEYS=/private/keys.json PRECISION=0x… node e2e/trade-live.mjs
//
// KEYS is a JSON list of four private keys. The funder opens and answers it.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createPublicClient, createWalletClient, formatEther, http, parseAbi, parseEther, parseEventLogs } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { bscTestnet } from "viem/chains";
import { MemoryStorage, ZamaSDK } from "@zama-fhe/sdk";
import { createConfig } from "@zama-fhe/sdk/viem";
import { node } from "@zama-fhe/sdk/node";
import { bscTestnet as bscFhe } from "@zama-fhe/sdk/chains";
import { precisionAbi, precisionFactoryAbi } from "../src/abi.ts";

const RPC = process.env.RPC ?? "https://bsc-testnet-rpc.publicnode.com";
const U = 1_000_000n, T = "0xbD875FBC6048461f703691793049Da082CeF9e78";
const transport = http(RPC, { retryCount: 6, retryDelay: 800 });
const chain = createPublicClient({ chain: bscTestnet, transport, pollingInterval: 1000 });
const wallet = (key) => createWalletClient({ account: privateKeyToAccount(key), chain: bscTestnet, transport });
const boss = wallet(process.env.FUNDER_KEY);
const people = JSON.parse(readFileSync(process.env.KEYS, "utf8")).slice(0, 4).map(wallet);
const [ada, cleo, dan, ben] = people;
const sdk = new Map(people.map((w) => [w, new ZamaSDK(createConfig({ chains: [{ ...bscFhe, network: RPC }], publicClient: chain, walletClient: w, relayers: { [bscFhe.id]: node() }, storage: new MemoryStorage() }))]));
const tokenAbi = parseAbi(["function underlying() view returns (address)", "function setOperator(address,uint48)", "function wrap(address,uint256)", "function mint(address,uint256)", "function approve(address,uint256) returns (bool)", "function confidentialBalanceOf(address) view returns (bytes32)"]);
const read = (address, abi, functionName, args = []) => chain.readContract({ address, abi, functionName, args });
const t0 = Date.now(), costs = {};
const log = (s) => console.log(`${((Date.now() - t0) / 1000).toFixed(0).padStart(4)}s  ${s}`);
const pause = (ms) => new Promise((ok) => setTimeout(ok, ms));
async function send(w, address, abi, functionName, args = []) {
  for (let attempt = 1; ; attempt++) {
    try {
      const call = { account: w.account, address, abi, functionName, args };
      const gas = ((await chain.estimateContractGas(call)) * 13n) / 10n;
      const r = await chain.waitForTransactionReceipt({ hash: await w.writeContract({ ...call, gas }) });
      if (r.status !== "success") throw new Error(`reverted: ${r.transactionHash}`);
      costs[functionName] = r.gasUsed;
      return r;
    } catch (e) {
      if (attempt === 4 || /reverted: 0x/.test(e.message)) throw e;
      await pause(2500 * attempt);
    }
  }
}
async function open(w, contractAddress, handles) {
  for (let attempt = 1; ; attempt++) {
    try {
      const out = await sdk.get(w).decryption.decryptValues(handles.map((encryptedValue) => ({ encryptedValue, contractAddress })));
      return handles.map((h) => out[h]);
    } catch (e) { if (attempt === 6) throw e; await pause(3000 * attempt); }
  }
}
const balance = async (w) => (await open(w, T, [await read(T, tokenAbi, "confidentialBalanceOf", [w.account.address])]))[0];
const encrypt = (w, market, values) => sdk.get(w).encrypt({ values: values.map((value) => ({ type: "euint64", value })), contractAddress: market, userAddress: w.account.address });
const clock = async () => Number((await chain.getBlock()).timestamp);
const until = async (t) => { while ((await clock()) < t) await pause(1500); };

const start = await chain.getBalance({ address: boss.account.address });
for (const w of people) if ((await chain.getBalance({ address: w.account.address })) < parseEther("0.0006")) {
  await chain.waitForTransactionReceipt({ hash: await boss.sendTransaction({ to: w.account.address, value: parseEther("0.0006") }) });
}
const usd = await read(T, tokenAbi, "underlying");
await Promise.all(people.map(async (w) => {
  await send(w, usd, tokenAbi, "mint", [w.account.address, 300n * U]);
  await send(w, usd, tokenAbi, "approve", [T, 300n * U]);
  await send(w, T, tokenAbi, "wrap", [w.account.address, 300n * U]);
}));
log("four wallets have private test USDC");

const closesAt = (await clock()) + 100, answerAt = closesAt + 240;
const made = await send(boss, process.env.PRECISION, precisionFactoryAbi, "createMarket", [{
  metadata: JSON.stringify({ title: "Test: sealed trading", details: "An automated test with wallets of ours. The answer is made up.", group: "other" }),
  unit: "points", source: 0, from: boss.account.address, metric: 0, option: 0, decimals: 2, closesAt, answerAt, resolveBy: answerAt + 86400,
  relative: false, cutoff: 1000n, minStake: 10n * U, maxStake: 200n * U, bonus: 0n, crowd: 3,
}]);
const market = parseEventLogs({ abi: precisionFactoryAbi, eventName: "MarketCreated", logs: made.logs })[0].args.market;
log(`market ${market}`);
const bets = [[ada, 4100n, 100n * U], [cleo, 4400n, 200n * U], [dan, 5000n, 100n * U]];
await Promise.all([...bets.map(async ([w, guess, stake]) => {
  await send(w, T, tokenAbi, "setOperator", [market, answerAt]);
  const e = await encrypt(w, market, [guess, stake]);
  await send(w, market, precisionAbi, "predict", [...e.encryptedValues, e.inputProof]);
}), send(ben, T, tokenAbi, "setOperator", [market, answerAt])]);
log("three predictions are in");
const before = await Promise.all([balance(ada), balance(ben)]);
await until(closesAt);

const id = (await read(market, precisionAbi, "positions")).findIndex((x) => x.owner === ada.account.address);
const asked = await encrypt(ada, market, [11_500n]);
await send(ada, market, precisionAbi, "list", [BigInt(id), asked.encryptedValues[0], asked.inputProof]);
const offer = async (i, ...values) => {
  const e = await encrypt(ben, market, values);
  await send(ben, market, precisionAbi, "offer", [BigInt(id), e.encryptedValues, e.inputProof, answerAt]);
  log(`offer ${i} made`);
  await send(ada, market, precisionAbi, "accept", [BigInt(i)]);
  log(`offer ${i} tried`);
};
await offer(0, 13_000n, 4200n, 4500n, 150n * U); // the number isn't in the range
await offer(1, 13_000n, 4000n, 4200n, 150n * U);
const [offers, held] = await Promise.all([read(market, precisionAbi, "offers"), read(market, precisionAbi, "positions")]);
assert.deepEqual(await open(ada, market, [offers[0].paid, offers[1].paid]), [0n, 122_500_000n]);
assert.deepEqual(await open(ben, market, [held[3].guess, held[3].stake, held[4].guess, held[4].stake]), [0n, 0n, 4100n, 100n * U]);
assert.deepEqual(await open(ada, market, [held[id].stake]), [0n]);
assert.equal((await balance(ada)) - before[0], 122_500_000n);
assert.equal(before[1] - (await balance(ben)), 122_500_000n);
log("the first missed and moved nothing; the second sold 100 USDC at 41.00 for 122.50 USDC");
// The seller can't read what the buyer asked for, even now.
await assert.rejects(sdk.get(ada).decryption.decryptValues([{ encryptedValue: offers[1].low, contractAddress: market }]));
log("the seller can't decrypt the buyer's range");

await until(answerAt);
await send(boss, market, precisionAbi, "answerNamed", [4100n]);
await send(boss, market, precisionAbi, "score", [5n]);
const handles = await read(market, precisionAbi, "resultHandles");
const r = await sdk.get(ada).decryption.decryptPublicValues(handles);
await send(boss, market, precisionAbi, "publish", [r.abiEncodedClearValues, r.decryptionProof]);
// Points: 100 x 1, 200 x 0.7, 100 x 0.1, so 250 parts of a pot of 400.
const had = await balance(ben);
await send(ben, market, precisionAbi, "claimPosition", [4n]);
const got = (await balance(ben)) - had;
assert.ok(got >= 159_999_999n && got <= 160_000_000n, `the buyer got ${got}`);
log("the buyer collected 160 USDC");
console.log("gas", JSON.stringify(costs, (_, v) => (typeof v === "bigint" ? Number(v) : v)));
console.log(`PASS, ${formatEther(start - (await chain.getBalance({ address: boss.account.address })))} BNB from the funder`);
process.exit(0);
