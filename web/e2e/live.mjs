// Plays five short markets through the website on BNB testnet, with Zama's real
// network encrypting and decrypting. Between them they use every feature. Needs a funded testnet key in FUNDER_KEY;
// WALLETS is a file where the throwaway wallets it makes are kept.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createPublicClient, createWalletClient, http, parseEther } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { bscTestnet } from "viem/chains";
const { chromium } = createRequire(import.meta.url)("playwright");

const transport = http("https://bsc-testnet-rpc.publicnode.com");
const chain = createPublicClient({ chain: bscTestnet, transport, pollingInterval: 1000 });
const SITE = process.env.SITE ?? "http://127.0.0.1:4173";
const MINUTES = Number(process.env.MINUTES ?? 18);
const SHOTS = new URL("./shots/", import.meta.url).pathname;
mkdirSync(SHOTS, { recursive: true });
const t0 = Date.now();
const log = (s) => console.log(`${((Date.now() - t0) / 1000).toFixed(0).padStart(4)}s  ${s}`);

const file = process.env.WALLETS;
if (!existsSync(file)) writeFileSync(file, JSON.stringify(Array.from({ length: 7 }, () => generatePrivateKey())), { mode: 0o600 });
const accounts = JSON.parse(readFileSync(file, "utf8")).map(privateKeyToAccount);
const funder = createWalletClient({ account: privateKeyToAccount(process.env.FUNDER_KEY), chain: bscTestnet, transport });
for (const a of accounts) {
  if ((await chain.getBalance({ address: a.address })) >= parseEther("0.003")) continue;
  await chain.waitForTransactionReceipt({ hash: await funder.sendTransaction({ to: a.address, value: parseEther("0.004") }) });
}
log("wallets funded");

const proxy = process.env.HTTPS_PROXY && { server: process.env.HTTPS_PROXY, bypass: "127.0.0.1" };
const browser = await chromium.launch({ proxy: proxy || undefined });
const problems = [];
async function person(name, account) {
  const wallet = createWalletClient({ account, chain: bscTestnet, transport });
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, acceptDownloads: true });
  await context.exposeFunction("__wallet", async (method, params) => {
    try {
      if (method === "eth_sendTransaction") {
        const { to, data, value, gas } = params[0];
        return { result: await wallet.sendTransaction({ to, data, value: value ? BigInt(value) : undefined, gas: gas ? BigInt(gas) : undefined }) };
      }
      if (method === "eth_signTypedData_v4") return { result: await account.signTypedData(JSON.parse(params[1])) };
      return { result: await chain.request({ method, params }) };
    } catch (e) { return { error: { code: e.code ?? -32000, message: e.message } }; }
  });
  await context.addInitScript((me) => {
    window.ethereum = {
      on() {}, removeListener() {},
      async request({ method, params }) {
        if (method === "eth_accounts" || method === "eth_requestAccounts") return [me];
        if (method === "wallet_switchEthereumChain") return null;
        const r = await window.__wallet(method, params ?? []);
        if (r.error) throw Object.assign(new Error(r.error.message), r.error);
        return r.result;
      },
    };
  }, account.address);
  const page = await context.newPage();
  page.on("console", (m) => m.type() === "error" && problems.push(`${name}: ${m.text()}`));
  page.on("pageerror", (e) => problems.push(`${name}: ${e.message}`));
  page.setDefaultTimeout(180000);
  return page;
}
async function settle(page, locator) {
  const err = page.locator("aside .error, form .error, .story .error");
  await locator.or(err).first().waitFor();
  if (await err.count()) throw new Error(`site says: ${await err.first().innerText()}`);
}
const local = (ms) => new Date(ms - new Date(ms).getTimezoneOffset() * 60000).toISOString().slice(0, 16);

const minute = (ms) => Math.floor(ms / 60000) * 60000;
const START = Date.now();
const closes = minute(START + MINUTES * 60000);
const missed = closes + 3 * 60000; // when the second market's sponsor is too late
const at = (ms) => new Promise((r) => setTimeout(r, Math.max(0, ms - Date.now())));
const sum = (page) => page.locator(".figures dd").allInnerTexts();

async function open(page, { title, options, resolves = START + 86400000, extra }) {
  await page.goto(`${SITE}/#/`);
  await page.goto(`${SITE}/#/new`);
  await page.fill("#title", title);
  await page.fill("#details", "A short test market.");
  for (const [i, o] of options.entries()) await page.fill(`#option-${i}`, o);
  await page.fill("#crowd", "3");
  await page.fill("#closes", local(closes));
  await page.fill("#resolves", local(resolves));
  await extra?.();
  await page.getByRole("button", { name: "Open the market" }).click();
  await settle(page, page.getByRole("heading", { name: "Run your market" }));
  log(`opened "${title}" ${page.url().split("/").pop()}`);
  return page.url();
}
async function back(page, url, name, amount) {
  if (page.url() !== url) await page.goto(url);
  await page.locator("#back-option option", { hasText: name }).waitFor({ state: "attached" });
  await page.selectOption("#back-option", { label: name });
  await page.fill("#back-amount", String(amount));
  await page.getByRole("button", { name: /Place private bet|Add to your bets/ }).click();
  await settle(page, page.getByText(`You staked ${amount} USDC on ${name}`));
}
const press = async (page, url, button, done) => {
  if (page.url() !== url) await page.goto(url); else await page.reload();
  await page.getByRole("button", { name: button }).click();
  await settle(page, done);
};

try {
  const sponsor = await person("sponsor", accounts[0]);
  const people = await Promise.all(accounts.slice(1).map((a, i) => person(`backer ${i + 1}`, a)));
  const [b1, b2, b3, b4, b5, b6] = people;

  // Invite-only, sealed split, two winning places, backers may add options.
  const main = await open(sponsor, {
    title: "Which privacy tools should BNB Chain fund?", options: ["Private payments", "Private voting", "Private lending"],
    extra: async () => {
      await sponsor.fill("#slice-0", "50");
      await sponsor.getByRole("button", { name: "Add a winning place" }).click();
      await sponsor.fill("#slice-1", "30");
      await sponsor.check("#sealed");
      await sponsor.check("#open-listing");
      await sponsor.check("#invite-only");
      await sponsor.fill("#invites", accounts.slice(1, 6).map((a) => a.address).join("\n"));
    },
  });
  await b6.goto(main);
  await b6.getByRole("heading", { name: "Invite-only" }).waitFor();
  await sponsor.fill("#invite-more", [accounts[6].address, funder.account.address].join("\n"));
  await sponsor.getByRole("button", { name: "Invite", exact: true }).click();
  await sponsor.waitForFunction(() => document.querySelector("#invite-more")?.value === "");
  log("an uninvited wallet was refused, then invited");

  const early = Promise.all([
    back(b1, main, "Private payments", 300), back(b2, main, "Private voting", 120), back(b3, main, "Private voting", 80),
  ]);
  const add = (async () => {
    await b4.goto(main);
    await b4.fill("#new-option", "Private identity");
    await b4.getByRole("button", { name: "Add", exact: true }).click();
    await b4.locator("#back-option option", { hasText: "Private identity" }).waitFor({ state: "attached" });
    log("a backer added an option");
  })();
  await Promise.all([early, add]);
  log("three bets in");
  await press(sponsor, main, "Update analytics", sponsor.getByRole("heading", { name: "Private payments has 60% of the money, but Private voting has the most backers" }));
  log("sponsor decrypted round 1");

  const second = Promise.all([
    back(b4, main, "Private identity", 200), back(b5, main, "Private payments", 50),
    back(b6, main, "Private voting", 150).then(() => back(b6, main, "Private lending", 100)),
  ]);
  // Meanwhile the sponsor opens three more.
  const late = await open(sponsor, { title: "Which month should the next hackathon start?", options: ["March", "May", "June"], resolves: missed });
  const small = await open(sponsor, { title: "Which logo do you prefer?", options: ["Panels", "Arrow", "Wave"] });
  const off = await open(sponsor, { title: "Where should we meet?", options: ["Online", "Lagos", "Lisbon"] });
  await sponsor.getByRole("button", { name: "Call off this market" }).click();
  await sponsor.getByRole("button", { name: "Take the reward back" }).click();
  await settle(sponsor, sponsor.getByText("This market was called off."));
  await sponsor.getByRole("button", { name: "Take the reward back" }).waitFor({ state: "detached" });
  log("a market was called off and its reward returned");
  // Forecasts, by team. Nobody joins the third team, which must not hide the others.
  const teams = [["Builders", accounts.slice(1, 4)], ["Investors", accounts.slice(4, 7)], ["Press", [funder.account]]];
  const fore = await open(sponsor, {
    title: "How likely is each launch month?", options: ["April", "July", "Later"],
    extra: async () => {
      await sponsor.check("#forecasts");
      await sponsor.check("#invite-only");
      await sponsor.check("#grouped");
      await sponsor.getByRole("button", { name: "Add a group" }).click();
      for (const [i, [name, who]] of teams.entries()) {
        await sponsor.fill(`#group-${i}`, name);
        await sponsor.fill(`#group-list-${i}`, who.map((a) => a.address).join("\n"));
      }
    },
  });
  await second;
  log("six backers in, one with bets on two options");
  await press(sponsor, main, "Update analytics", sponsor.getByText(/^Biggest move: /));
  assert.deepEqual((await sum(sponsor)).slice(0, 2), ["6", "1,000"]);
  assert.equal((await sum(sponsor))[5], "1.2");
  await sponsor.getByText("Turnout, of 7 invited").waitFor();
  await sponsor.getByText("See the numbers").click();
  await sponsor.screenshot({ path: `${SHOTS}live-analytics.png`, fullPage: true });
  log("sponsor decrypted round 2, with movement over time and turnout");

  await Promise.all([back(b1, late, "March", 100), back(b2, late, "May", 60), back(b3, late, "March", 40), back(b4, small, "Panels", 70)]);
  const said = [[70, 30, 0], [50, 30, 20], [100, 0, 0], [10, 60, 30], [0, 80, 20], [20, 40, 40]];
  await Promise.all(people.map(async (p, i) => {
    await p.goto(fore);
    for (const k of [0, 1, 2]) await p.fill(`#spread-${k}`, String(said[i][k]));
    await p.fill("#back-amount", "100");
    await p.getByRole("button", { name: "Place private forecast" }).click();
    await settle(p, p.getByText("Your forecast is in, with 100 USDC behind it"));
  }));
  log("six forecasts in, from two teams");
  assert.ok(Date.now() < closes, "bets took longer than the backing period; raise MINUTES");
  log("bets placed in the other two markets");

  await at(closes + 6000);
  await Promise.all([
    press(b5, main, "Reveal the totals", b5.getByText("Total staked, USDC")),
    press(b2, late, "Reveal the totals", b2.getByText("Total staked, USDC")),
    press(b4, small, "Reveal the totals", b4.getByText("This market was called off.")),
  ]);
  assert.equal((await sum(b5))[1], "1,000");
  // Whole stakes: 300, 120, 80, 200, 50 and 250.
  assert.deepEqual(await b5.locator(".sizes b").allInnerTexts(), ["0", "0", "2", "2", "2", "0"]);
  await b5.getByText("The three largest backers hold 75% of the money").waitFor();
  assert.equal((await sum(b2))[1], "200");
  log("totals published by backers; the market with one backer revealed nothing");
  await press(b4, small, "Take my stake back", b4.getByText("You've been paid in full."));
  await sponsor.goto(small);
  await sponsor.getByRole("button", { name: "Take the reward back" }).click();
  await sponsor.getByRole("button", { name: "Take the reward back" }).waitFor({ state: "detached" });
  log("stake and reward both returned from it");
  await press(b1, late, "Take my stake back", b1.getByText("Your stake is back with you"));
  log("a stake was taken back before winners were named");

  await sponsor.goto(main);
  await sponsor.selectOption("#winner-0", { label: "Private payments" });
  await sponsor.selectOption("#winner-1", { label: "Private voting" });
  await sponsor.getByRole("button", { name: "Confirm, this is final" }).click();
  await settle(sponsor, sponsor.getByRole("heading", { name: "Where the reward went" }));
  await sponsor.getByRole("button", { name: "Decrypt my updates" }).click();
  await settle(sponsor, sponsor.getByText(/^Biggest move: /));
  await sponsor.screenshot({ path: `${SHOTS}live-settled.png`, fullPage: true });
  log("two winners named, sealed split opened");
  await Promise.all(people.map((p) => press(p, main, /^Claim/, p.getByText("You've been paid in full."))));
  log("all six paid");

  await at(missed + 6000);
  await press(b3, late, "Share the reward", b3.getByRole("heading", { name: "Where the reward went" }));
  log("the sponsor missed the deadline, so a backer released the reward");
  await Promise.all([
    press(b1, late, "Claim my reward", b1.getByText("You've been paid in full.")),
    press(b2, late, "Claim stake and reward", b2.getByText("You've been paid in full.")),
    press(b3, late, "Claim stake and reward", b3.getByText("You've been paid in full.")),
  ]);
  log("all three paid");

  await b1.goto(`${SITE}/#/record`);
  await b1.getByRole("button", { name: "Show my record" }).click();
  const mine = b1.locator(".mine .tiles dd");
  await settle(b1, mine.first());
  // 500 x 300/350 + 200/6 from the first market, 1,000 x 100/200 from the second
  assert.deepEqual(await mine.allInnerTexts(), ["2", "400", "961.9", "240.5%"]);
  await b1.screenshot({ path: `${SHOTS}live-record.png`, fullPage: true });
  log("a backer's record across two markets adds up: 961.90 USDC in rewards");
  await b1.goto(`${SITE}/#/wallet`);
  await b1.getByRole("button", { name: "Show balance" }).click();
  await b1.locator(".balances dd").nth(1).waitFor();
  await b1.fill("#funds-amount", "500");
  await b1.getByRole("button", { name: "Make public again" }).click();
  await b1.waitForFunction(() => !document.querySelector("main .step") || document.querySelector("main .error"));
  assert.equal(await b1.locator("main .error").count(), 0);
  log("500 USDC withdrawn to public");

  await press(b6, fore, "Reveal the totals", b6.getByRole("heading", { name: "April looks most likely, at 42%" }));
  await press(b6, fore, "Reveal results by group", b6.getByRole("heading", { name: "Builders, 3 backers" }));
  await b6.getByRole("heading", { name: "Investors, 3 backers" }).waitFor();
  assert.equal(await b6.getByText(/^Press/).count(), 0);
  log("forecast totals and both teams' results published by a backer");
  await sponsor.goto(fore);
  await sponsor.selectOption("#winner-0", { label: "April" });
  await sponsor.getByRole("button", { name: "Confirm, this is final" }).click();
  await settle(sponsor, sponsor.getByRole("heading", { name: "Where the reward went" }));
  await sponsor.screenshot({ path: `${SHOTS}live-forecast.png`, fullPage: true });
  const rewards = await Promise.all(people.map(async (p) => {
    await p.goto(fore);
    await p.getByRole("button", { name: "Show my forecast" }).click();
    const line = await p.locator("tr", { has: p.getByRole("cell", { name: "Reward", exact: true }) }).innerText();
    await p.getByRole("button", { name: /^Claim/ }).click();
    await settle(p, p.getByText("You've been paid in full."));
    return Number(line.replaceAll(",", "").match(/([\d.]+) USDC/)[1]);
  }));
  assert.ok(Math.abs(rewards.reduce((a, b) => a + b, 0) - 1000) < 0.05, rewards.join());
  log(`forecasters paid by accuracy: ${rewards.join(", ")}`);
  if (problems.length) console.log("console:", problems.map((p) => p.slice(0, 300)).join("\n"));
  log("PASS");
} catch (e) {
  for (const [i, c] of browser.contexts().entries()) for (const p of c.pages()) await p.screenshot({ path: `${SHOTS}live-fail-${i}.png`, fullPage: true }).catch(() => {});
  console.error(problems.slice(-6).map((p) => p.slice(0, 1500)).join("\n"));
  console.error(e);
  process.exitCode = 1;
} finally {
  await browser.close();
}
