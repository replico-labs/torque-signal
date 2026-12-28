// Plays one short market through the website on BNB testnet, with Zama's real
// network encrypting and decrypting. Needs a funded testnet key in FUNDER_KEY;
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
const MINUTES = Number(process.env.MINUTES ?? 9);
const SHOTS = new URL("./shots/", import.meta.url).pathname;
mkdirSync(SHOTS, { recursive: true });
const t0 = Date.now();
const log = (s) => console.log(`${((Date.now() - t0) / 1000).toFixed(0).padStart(4)}s  ${s}`);

const file = process.env.WALLETS;
if (!existsSync(file)) writeFileSync(file, JSON.stringify([0, 1, 2, 3].map(generatePrivateKey)), { mode: 0o600 });
const accounts = JSON.parse(readFileSync(file, "utf8")).map(privateKeyToAccount);
const funder = createWalletClient({ account: privateKeyToAccount(process.env.FUNDER_KEY), chain: bscTestnet, transport });
for (const a of accounts) {
  if ((await chain.getBalance({ address: a.address })) >= parseEther("0.003")) continue;
  await chain.waitForTransactionReceipt({ hash: await funder.sendTransaction({ to: a.address, value: parseEther("0.006") }) });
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

try {
  const sponsor = await person("sponsor", accounts[0]);
  await sponsor.goto(`${SITE}/#/new`);
  await sponsor.fill("#title", "Which BNB Chain privacy project deserves more attention?");
  await sponsor.fill("#details", "A short test market. The leading option is named the winner.");
  for (const [i, o] of ["Private payments", "Private voting", "Private lending"].entries()) await sponsor.fill(`#option-${i}`, o);
  await sponsor.fill("#crowd", "3");
  await sponsor.fill("#closes", local(Date.now() + MINUTES * 60000));
  await sponsor.fill("#resolves", local(Date.now() + 86400000));
  const closes = Math.floor((Date.now() + MINUTES * 60000) / 60000) * 60000;
  await sponsor.check("#sealed");
  await sponsor.getByRole("button", { name: "Open the market" }).click();
  await settle(sponsor, sponsor.getByRole("heading", { name: "Run your market" }));
  const url = sponsor.url();
  log(`market opened ${url.split("/").pop()}`);

  const bets = [[0, 300], [1, 120], [1, 80]];
  const backers = await Promise.all(bets.map(async ([option, amount], i) => {
    const page = await person(`backer ${i + 1}`, accounts[i + 1]);
    await page.goto(url);
    await page.selectOption("#back-option", String(option));
    await page.fill("#back-amount", String(amount));
    await page.getByRole("button", { name: "Place private bet" }).click();
    await settle(page, page.getByText(`You staked ${amount} USDC on`));
    log(`backer ${i + 1} is in`);
    return page;
  }));

  await sponsor.reload();
  await sponsor.getByRole("button", { name: "Update analytics" }).click();
  await settle(sponsor, sponsor.getByRole("heading", { name: "Private payments has 60% of the money, but Private voting has the most backers" }));
  await sponsor.screenshot({ path: `${SHOTS}live-analytics.png`, fullPage: true });
  log("sponsor decrypted the analytics");

  await new Promise((r) => setTimeout(r, Math.max(0, closes - Date.now() + 5000)));
  const anyone = backers[1];
  await anyone.reload();
  await anyone.getByRole("button", { name: "Reveal the totals" }).click();
  await settle(anyone, anyone.getByText("Total staked, USDC"));
  assert.equal(await anyone.locator(".tiles dd").nth(1).innerText(), "500");
  log("totals decrypted by the key network and published");

  await sponsor.reload();
  await sponsor.selectOption("#winner-0", "0");
  await sponsor.getByRole("button", { name: "Confirm, this is final" }).click();
  await settle(sponsor, sponsor.getByRole("heading", { name: "Where the reward went" }));
  log("winner named");
  await Promise.all(backers.map(async (page) => {
    await page.reload();
    await page.getByRole("button", { name: /^Claim/ }).click();
    await settle(page, page.getByText("You've been paid in full."));
  }));
  log("everyone paid");

  const winner = backers[0];
  await winner.goto(`${SITE}/#/wallet`);
  await winner.getByRole("button", { name: "Show balance" }).click();
  // 1,000 converted, 300 staked and returned, 800 won, 200 / 3 for taking part
  await winner.locator(".balances dd", { hasText: "1,866.67" }).or(winner.locator("main .error")).first().waitFor();
  log(`winner's private balance: ${await winner.locator(".balances dd").nth(1).innerText()}`);
  await winner.fill("#funds-amount", "500");
  await winner.getByRole("button", { name: "Make public again" }).click();
  await winner.locator(".balances dd", { hasText: /^500$/ }).or(winner.locator("main .error")).first().waitFor();
  assert.equal(await winner.locator("main .error").count(), 0);
  log("winner withdrew 500 public USDC");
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
