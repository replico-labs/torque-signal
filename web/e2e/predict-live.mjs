// Plays a prediction on BNB testnet with real encryption, settled by a Chainlink
// price. Every payout is decrypted and compared with the formula. About 8 minutes,
// plus up to half an hour for the testnet price feed to update.
//
//   FUNDER_KEY=0x… KEYS=/private/keys.json PRECISION=0x… node e2e/predict-live.mjs
//
// KEYS is a JSON list of the four players' private keys.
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
const transport = http(RPC, { retryCount: 6, retryDelay: 800 });
const chain = createPublicClient({ chain: bscTestnet, transport, pollingInterval: 1000 });
const wallet = (key) => createWalletClient({ account: privateKeyToAccount(key), chain: bscTestnet, transport });
const zama = (w) => new ZamaSDK(createConfig({ chains: [{ ...bscFhe, network: RPC }], publicClient: chain, walletClient: w, relayers: { [bscFhe.id]: node() }, storage: new MemoryStorage() }));
const t0 = Date.now();
const log = (s) => console.log(`${((Date.now() - t0) / 1000).toFixed(0).padStart(4)}s  ${s}`);
const U = 1_000_000n;
const FEED = "0x2514895c72f50D8bd4B4F9b1110F0D6bD2c97526"; // BNB / USD

const factory = process.env.PRECISION;
const boss = wallet(process.env.FUNDER_KEY);
const keys = JSON.parse(readFileSync(process.env.KEYS, "utf8"));
const players = keys.slice(0, 4).map(wallet);
const tokenAbi = parseAbi([
  "function underlying() view returns (address)", "function rate() view returns (uint256)", "function setOperator(address,uint48)",
  "function wrap(address,uint256)", "function mint(address,uint256)", "function approve(address,uint256) returns (bool)", "function confidentialBalanceOf(address) view returns (bytes32)",
]);
const feedAbi = parseAbi(["function latestRoundData() view returns (uint80,int256,uint256,uint256,uint80)", "function getRoundData(uint80) view returns (uint80,int256,uint256,uint256,uint80)"]);
const read = (address, abi, functionName, args = []) => chain.readContract({ address, abi, functionName, args });
const costs = {};
async function send(w, address, abi, functionName, args = []) {
  const call = { account: w.account, address, abi, functionName, args };
  for (let attempt = 1; ; attempt++) {
    try {
      const gas = ((await chain.estimateContractGas(call)) * 12n) / 10n;
      const r = await chain.waitForTransactionReceipt({ hash: await w.writeContract({ ...call, gas }), timeout: 120_000 });
      if (r.status !== "success") throw new Error(`${functionName} reverted: ${r.transactionHash}`);
      (costs[functionName] ??= []).push(Number(r.gasUsed));
      return r;
    } catch (e) {
      // The public node can answer from a block or two behind.
      if (attempt === 4 || /reverted: 0x/.test(e.message)) throw e;
      await new Promise((ok) => setTimeout(ok, 3000 * attempt));
    }
  }
}
const now = async () => Number((await chain.getBlock()).timestamp);
const until = async (t) => { while ((await now()) < t) await new Promise((r) => setTimeout(r, 4000)); };
const sdks = new Map();
const sdk = (w) => sdks.get(w) ?? sdks.set(w, zama(w)).get(w);
async function decrypt(w, contractAddress, handles) {
  for (let attempt = 1; ; attempt++) {
    try {
      const out = await sdk(w).decryption.decryptValues(handles.map((encryptedValue) => ({ encryptedValue, contractAddress })));
      return handles.map((h) => BigInt(out[h]));
    } catch (e) { if (attempt === 5) throw e; await new Promise((r) => setTimeout(r, 4000 * attempt)); }
  }
}
const encrypt = (w, contractAddress, values) => sdk(w).encrypt({ values, contractAddress, userAddress: w.account.address });

const token = await read(factory, precisionFactoryAbi, "token");
const underlying = await read(token, tokenAbi, "underlying");
log(`funder has ${formatEther(await chain.getBalance({ address: boss.account.address }))} BNB`);

// Money: 300 USDC for each player, and a bonus.
await send(boss, underlying, tokenAbi, "mint", [boss.account.address, 5000n * U]);
await send(boss, underlying, tokenAbi, "approve", [token, 3000n * U]);
await send(boss, underlying, tokenAbi, "approve", [factory, 50n * U]);
for (const w of players) {
  await send(boss, token, tokenAbi, "wrap", [w.account.address, 300n * U]);
  const has = await chain.getBalance({ address: w.account.address });
  const want = parseEther("0.0007");
  if (has < want) await chain.waitForTransactionReceipt({ hash: await boss.sendTransaction({ to: w.account.address, value: want - has }) });
}
log("wallets funded");

const start = await now();
const closesAt = start + 200;
const made = (r, abi) => parseEventLogs({ abi, eventName: "MarketCreated", logs: r.logs })[0].args.market;
const common = { closesAt, minStake: 10n * U, maxStake: 200n * U, crowd: 3, decimals: 2 };
const open = async (title, c) => made(await send(boss, factory, precisionFactoryAbi, "createMarket", [{ metadata: JSON.stringify({ title, details: "An automated test with wallets of ours." }), metric: 0, option: 0, bonus: 0n, ...common, ...c }]), precisionFactoryAbi);
const price = await open("Test: BNB / USD in a few minutes", { unit: "USD", source: 2, from: FEED, answerAt: closesAt, resolveBy: closesAt + 86400, relative: true, cutoff: 500n, bonus: 50n * U });
log(`market ${price}`);

const spot = (await read(FEED, feedAbi, "latestRoundData"))[1] / 1_000_000n;
const bets = {
  [price]: [[spot, 40n], [(spot * 101n) / 100n, 90n], [(spot * 97n) / 100n, 65n], [(spot * 130n) / 100n, 25n]],
};
await Promise.all(players.map(async (w, i) => {
  for (const at of [price]) {
    const [guess, usd] = bets[at][i];
    await send(w, token, tokenAbi, "setOperator", [at, closesAt]);
    const e = await encrypt(w, at, [{ type: "euint64", value: guess }, { type: "euint64", value: usd * U }]);
    await send(w, at, precisionAbi, "predict", [e.encryptedValues[0], e.encryptedValues[1], e.inputProof]);
  }
}));
log("four predictions in");
const publicly = async (address, abi, publish) => {
  const r = await sdk(boss).decryption.decryptPublicValues(await read(address, abi, "resultHandles"));
  await send(boss, address, abi, publish, [r.abiEncodedClearValues, r.decryptionProof]);
};
async function finish(at, bonus) {
  while ((await read(at, precisionAbi, "phase")) === 2) await send(boss, at, precisionAbi, "score", [5n]);
  await publicly(at, precisionAbi, "publish");
  assert.equal(await read(at, precisionAbi, "phase"), 4);
  const [answer, reach, staked] = await Promise.all(["answer", "reach", "finalStaked"].map((f) => read(at, precisionAbi, f)));
  const points = bets[at].map(([g, s]) => { const off = g > answer ? g - answer : answer - g; return s * U * (off >= reach ? 0n : ((reach - off) * 10_000n) / reach); });
  const sum = points.reduce((a, b) => a + b, 0n), pot = bets[at].reduce((a, [, s]) => a + s * U, bonus);
  assert.equal(staked + bonus, pot);
  log(`answer ${Number(answer) / 100}, pot ${pot / U} USDC`);
  let paid = 0n;
  for (const [i, w] of players.entries()) {
    const balance = async () => (await decrypt(w, token, [await read(token, tokenAbi, "confidentialBalanceOf", [w.account.address])]))[0];
    const before = await balance();
    await send(w, at, precisionAbi, "claim");
    await new Promise((r) => setTimeout(r, 3000));
    const got = (await balance()) - before, due = (pot * points[i]) / sum;
    paid += got;
    assert.ok(got <= due && due - got <= 1n, `player ${i + 1} got ${got}, due ${due}`);
    log(`player ${i + 1}: said ${Number(bets[at][i][0]) / 100}, staked ${bets[at][i][1]}, got ${(Number(got) / 1e6).toFixed(2)}`);
  }
  assert.ok(pot - paid <= 4n);
}

await until(closesAt);
let round;
for (;;) {
  const [id, , , updated] = await read(FEED, feedAbi, "latestRoundData");
  if (Number(updated) >= closesAt) { round = id; break; }
  await new Promise((r) => setTimeout(r, 5000));
}
while (Number((await read(FEED, feedAbi, "getRoundData", [round - 1n]))[3]) >= closesAt) round--;
await send(players[3], price, precisionAbi, "answerFromFeed", [round]);
log("price brought in by a player");
await finish(price, 50n * U);

log(`gas: ${Object.entries(costs).map(([k, v]) => `${k} ${Math.round(v.reduce((a, b) => a + b) / v.length).toLocaleString("en-US")}`).join(", ")}`);
log("PASS");
process.exit(0);
