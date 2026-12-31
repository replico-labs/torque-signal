// Plays a whole market through the website in a real browser: a sponsor, six
// backers, a local anvil node, and Zama's cleartext test stack in place of the
// encrypted network. Run e2e/local.sh, which starts all of that first.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
const { chromium } = createRequire(import.meta.url)("playwright");

const RPC = "http://127.0.0.1:8545";
const SITE = process.env.SITE ?? "http://127.0.0.1:4173";
const SHOTS = new URL("./shots/", import.meta.url).pathname;
mkdirSync(SHOTS, { recursive: true });

let id = 0;
async function rpc(method, params = []) {
  const r = await (await fetch(RPC, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }) })).json();
  if (r.error) throw Object.assign(new Error(r.error.message), r.error);
  return r.result;
}
const accounts = await rpc("eth_accounts");
const browser = await chromium.launch();
const problems = [];

/** A browser with its own wallet: anvil signs for its unlocked accounts. */
async function person(name, account, viewport = { width: 1280, height: 900 }) {
  const context = await browser.newContext({ viewport, acceptDownloads: true });
  await context.exposeFunction("__rpc", async (method, params) => {
    try { return { result: await rpc(method, params) }; } catch (e) { return { error: { code: e.code, message: e.message, data: e.data } }; }
  });
  await context.addInitScript((me) => {
    window.ethereum = {
      on() {}, removeListener() {},
      async request({ method, params }) {
        if (method === "eth_accounts" || method === "eth_requestAccounts") return [me];
        if (method === "wallet_switchEthereumChain") return null;
        const r = await window.__rpc(method, params ?? []);
        if (r.error) throw Object.assign(new Error(r.error.message), r.error);
        return r.result;
      },
    };
  }, account);
  const page = await context.newPage();
  page.on("console", (m) => m.type() === "error" && problems.push(`${name}: ${m.text()}`));
  page.on("pageerror", (e) => problems.push(`${name}: ${e.message}`));
  page.setDefaultTimeout(20000);
  page.shot = (n) => page.screenshot({ path: `${SHOTS}${n}.png`, fullPage: true });
  return page;
}
const skip = async (seconds) => { await rpc("evm_increaseTime", [seconds]); await rpc("evm_mine"); };
/** Waits for the finish of an action, failing at once if the site shows an error. */
async function settle(page, locator) {
  await locator.or(page.locator("aside .error, form .error, .story .error")).first().waitFor();
  const err = page.locator("aside .error, form .error, .story .error");
  if (await err.count()) throw new Error(`site says: ${await err.first().innerText()}`);
}
const noSidewaysScroll = async (page, where) =>
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `sideways scroll on ${where}`);

try {
  const sponsor = await person("sponsor", accounts[1]);
  await sponsor.goto(`${SITE}/#/`);
  await sponsor.getByRole("heading", { name: /Know what the crowd/ }).waitFor();
  await sponsor.goto(`${SITE}/#/new`);
  await sponsor.fill("#title", "Which team should the ecosystem fund back next?");
  await sponsor.fill("#details", "We name the winner after the demo day vote.");
  for (const [i, o] of ["Night Market", "Tidepool", "Paper Lantern"].entries()) await sponsor.fill(`#option-${i}`, o);
  await sponsor.fill("#crowd", "3");
  await sponsor.check("#sealed");
  await sponsor.shot("create");
  const download = sponsor.waitForEvent("download");
  await sponsor.getByRole("button", { name: "Open the market" }).click();
  await download;
  await settle(sponsor, sponsor.getByRole("heading", { name: "Run your market" }));
  const url = sponsor.url();
  console.log("market opened");

  // MetaMask refuses with plain objects, and may connect later on its own.
  const stranger = await (await browser.newContext()).newPage();
  stranger.setDefaultTimeout(20000);
  await stranger.addInitScript((me) => {
    let connected = false, tries = 0;
    const heard = {};
    window.ethereum = {
      on(name, f) { heard[name] = f; }, removeListener() {},
      async request({ method }) {
        if (method === "eth_accounts") return connected ? [me] : [];
        if (method === "eth_chainId") return "0x7a69";
        throw tries++ ? { code: -32002, message: "Already processing eth_requestAccounts. Please wait." } : { code: 4001, message: "User rejected the request." };
      },
    };
    window.approve = () => { connected = true; heard.accountsChanged([me]); };
  }, accounts[9]);
  await stranger.goto(`${SITE}/#/wallet`);
  const ask = stranger.locator("header").getByRole("button", { name: "Connect wallet" });
  await ask.click();
  await stranger.getByText("You cancelled the request in your wallet.").waitFor();
  await ask.click();
  await stranger.getByText("Your wallet already has a request waiting.").waitFor();
  await stranger.evaluate(() => window.approve());
  await stranger.locator("header .account").waitFor();
  assert.equal(await stranger.locator("p.error").count(), 0);
  await stranger.close();
  console.log("wallet refusals are explained, and cleared once connected");

  // A second sponsor's invite-only market, which is then called off.
  const host = await person("host", accounts[8]);
  await host.goto(`${SITE}/#/new`);
  await host.fill("#title", "Team offsite: where to?");
  await host.fill("#option-0", "Sea");
  await host.fill("#option-1", "Hills");
  await host.check("#invite-only");
  await host.getByRole("button", { name: "Open the market" }).click();
  await settle(host, host.getByRole("heading", { name: "Run your market" }));
  const guest = await person("guest", accounts[9]);
  await guest.goto(host.url());
  await guest.getByRole("heading", { name: "Invite-only" }).waitFor();
  await host.fill("#invite-more", accounts[9]);
  await host.getByRole("button", { name: "Invite", exact: true }).click();
  await host.waitForFunction(() => document.querySelector("#invite-more")?.value === "");
  await guest.reload();
  await guest.getByRole("heading", { name: "Back an option" }).waitFor();
  await host.getByRole("button", { name: "Call off this market" }).click();
  await host.getByRole("button", { name: "Take the reward back" }).click();
  await host.getByRole("button", { name: "Take the reward back" }).waitFor({ state: "detached" });
  await host.goto(`${SITE}/#/wallet`);
  await host.getByRole("button", { name: "Show balance" }).click();
  await host.locator(".balances dd", { hasText: "1,000" }).waitFor();
  console.log("invite-only and call-off work");

  const bets = [[0, 400], [1, 60], [1, 50], [1, 40], [0, 250], [2, 120]];
  const backers = [];
  const back = async (i) => {
    const page = await person(`backer ${i + 1}`, accounts[i + 2], i === 0 ? { width: 390, height: 844 } : undefined);
    backers[i] = page;
    await page.goto(url);
    await page.selectOption("#back-option", String(bets[i][0]));
    await page.fill("#back-amount", String(bets[i][1]));
    if (i === 0) { await page.shot("market-open-phone"); await noSidewaysScroll(page, "phone market"); }
    await page.getByRole("button", { name: "Place private bet" }).click();
    await settle(page, page.getByText(`You staked ${bets[i][1]} USDC on`));
  };
  await Promise.all([0, 1, 2].map(back));
  await backers[0].shot("backed-phone");
  console.log("three backers in");

  await skip(86400);
  await sponsor.reload();
  await sponsor.getByRole("button", { name: "Update analytics" }).click();
  await settle(sponsor, sponsor.getByRole("heading", { name: "Night Market has 78% of the money, but Tidepool has the most backers" }));
  await back(3);
  await skip(86400);
  // One new backer is below the crowd of three: the sponsor must see no change.
  await sponsor.reload();
  await sponsor.getByRole("button", { name: "Update analytics" }).click();
  await settle(sponsor, sponsor.locator(".figures dd").first());
  assert.equal(await sponsor.locator(".figures dd").first().innerText(), "3");
  console.log("a lone new backer stays hidden from the sponsor");
  await Promise.all([4, 5].map(back));
  await skip(86400);
  await sponsor.reload();
  await sponsor.getByRole("button", { name: "Update analytics" }).click();
  await settle(sponsor, sponsor.getByRole("heading", { name: "Probability over time" }));
  assert.equal(await sponsor.locator(".figures dd").first().innerText(), "6");
  await sponsor.getByText("Biggest move: Paper Lantern gained 13 points").waitFor();
  await sponsor.getByText("37 points more money").waitFor();
  // Only one option can have three backers here, so there's nothing fair to compare.
  await sponsor.getByText("once two options have at least 3 backers each").waitFor();
  // Stakes of 400, 60, 50, 40, 250 and 120, with bands from 10, 20, 50, 100, 250 and 1,000.
  const bands = (page) => page.locator(".sizes b").allInnerTexts();
  assert.deepEqual(await bands(sponsor), ["0", "1", "2", "1", "2", "0"]);
  await sponsor.getByText("See the numbers").click();
  await sponsor.shot("sponsor-analytics");
  console.log("analytics moved to six");

  await skip(5 * 86400);
  const anyone = backers[4];
  await anyone.reload();
  await anyone.getByRole("button", { name: "Reveal the totals" }).click();
  await settle(anyone, anyone.getByText("Total staked, USDC"));
  assert.equal(await anyone.locator(".figures dd").nth(1).innerText(), "920");
  assert.deepEqual(await bands(anyone), ["0", "1", "2", "1", "2", "0"]);
  await anyone.getByText("The three largest backers hold 84% of the money").waitFor(); // 770 of 920
  console.log("totals published by a backer");

  // A backer takes the stake back first and the reward later.
  await anyone.getByRole("button", { name: "Take my stake back" }).click();
  await settle(anyone, anyone.getByText("Your stake is back with you"));

  await sponsor.reload();
  await sponsor.selectOption("#winner-0", "0");
  await sponsor.shot("sponsor-resolve");
  await sponsor.getByRole("button", { name: "Confirm, this is final" }).click();
  await settle(sponsor, sponsor.getByRole("heading", { name: "Where the reward went" }));
  console.log("winner named with sealed rules opened");

  await Promise.all(backers.map(async (page, i) => {
    await page.reload();
    if (i === 0) {
      await page.getByRole("button", { name: "Show my bets" }).click();
      // 800 x 400/650 for the winner, plus 200/6 for taking part
      await page.getByText("525.64 USDC").waitFor();
      await page.shot("settled-phone");
      await noSidewaysScroll(page, "phone results");
    }
    await page.getByRole("button", { name: /^Claim/ }).click();
    await settle(page, page.getByText("You've been paid in full."));
  }));
  await sponsor.reload();
  await sponsor.getByRole("heading", { name: "Where the reward went" }).waitFor();
  await sponsor.getByRole("button", { name: "Decrypt my updates" }).click();
  await settle(sponsor, sponsor.getByText(/^Biggest move: /));
  await sponsor.shot("settled");
  console.log("everyone paid");

  const winner = backers[0];
  await winner.goto(`${SITE}/#/wallet`);
  await winner.getByRole("button", { name: "Show balance" }).click();
  // 1,000 converted for a 400 stake: 600 left over, plus 400 and 525.64 paid out
  await winner.locator(".balances dd", { hasText: "1,525.64" }).waitFor();
  await winner.fill("#funds-amount", "900");
  await winner.getByRole("button", { name: "Make public again" }).click();
  await winner.locator(".balances dd", { hasText: /^900$/ }).waitFor();
  await winner.shot("wallet-phone");
  console.log("winner withdrew to public USDC");

  // Disconnecting lasts through a reload, and connecting again undoes it.
  await noSidewaysScroll(winner, "phone wallet");
  const account = winner.locator("header .account");
  await winner.getByRole("button", { name: "Disconnect" }).click();
  await account.waitFor({ state: "detached" });
  await winner.reload();
  const again = winner.locator("header").getByRole("button", { name: "Connect wallet" });
  await again.waitFor();
  await winner.waitForTimeout(500);
  assert.equal(await account.count(), 0);
  await again.click();
  await account.waitFor();
  await winner.reload();
  await account.waitFor();
  console.log("disconnect and reconnect work");

  // Track record: 650 of 920 was on the winner, and backer 1 had it all there.
  await winner.goto(`${SITE}/#/record`);
  await winner.getByRole("heading", { name: "The crowd was right in 1 of 1 market" }).waitFor();
  await winner.getByRole("button", { name: "Show my record" }).click();
  const mine = winner.locator(".mine .tiles dd");
  await mine.first().waitFor();
  assert.deepEqual(await mine.allInnerTexts(), ["1", "400", "525.64", "131.4%", "100"]);
  await winner.shot("record-phone");
  await noSidewaysScroll(winner, "phone record");
  console.log("track record adds up");

  // An invite-only forecast market with two teams of three.
  await host.goto(`${SITE}/#/new`);
  await host.fill("#title", "How likely is each launch date?");
  await host.check("#forecasts");
  for (const [i, o] of ["January", "February", "Later"].entries()) await host.fill(`#option-${i}`, o);
  await host.fill("#crowd", "3");
  await host.check("#invite-only");
  await host.check("#grouped");
  await host.fill("#group-0", "Engineering");
  await host.fill("#group-list-0", accounts.slice(2, 5).join("\n"));
  await host.fill("#group-1", "Marketing");
  await host.fill("#group-list-1", accounts.slice(5, 8).join("\n"));
  // This chain's clock was moved ahead, so the form's own dates are in its past.
  const now = Number((await rpc("eth_getBlockByNumber", ["latest", false])).timestamp) * 1000;
  const date = (days) => { const t = now + days * 86400000; return new Date(t - new Date(t).getTimezoneOffset() * 60000).toISOString().slice(0, 16); };
  await host.fill("#closes", date(7));
  await host.fill("#resolves", date(14));
  await host.shot("create-forecast");
  await host.getByRole("button", { name: "Open the market" }).click();
  await settle(host, host.getByRole("heading", { name: "Run your market" }));
  const forecastUrl = host.url();
  const said = [[70, 30, 0], [50, 30, 20], [100, 0, 0], [10, 60, 30], [0, 80, 20], [20, 40, 40]];
  await Promise.all(backers.map(async (page, i) => {
    await page.goto(forecastUrl);
    for (const k of [0, 1, 2]) await page.fill(`#spread-${k}`, String(said[i][k]));
    await page.fill("#back-amount", "100");
    if (i === 0) {
      await page.fill("#spread-2", "5");
      await page.getByRole("button", { name: "Place private forecast" }).click();
      await page.getByText("Your percentages need to add up to 100.").waitFor();
      await page.fill("#spread-2", "0");
      await page.shot("forecast-phone");
      await noSidewaysScroll(page, "phone forecast");
    }
    await page.getByRole("button", { name: "Place private forecast" }).click();
    await page.getByText("Your forecast is in, with 100 USDC behind it").waitFor();
  }));
  console.log("six forecasts in");
  await skip(8 * 86400);
  await host.reload();
  await host.getByRole("button", { name: "Reveal the totals" }).click();
  await settle(host, host.getByText("Total staked, USDC"));
  assert.equal(await host.locator(".figures dd").nth(1).innerText(), "600");
  await host.getByRole("heading", { name: "January looks most likely, at 42%" }).waitFor();
  await host.getByRole("button", { name: "Reveal results by group" }).click();
  await settle(host, host.getByRole("heading", { name: "Engineering, 3 backers" }));
  await host.getByRole("heading", { name: "Marketing, 3 backers" }).waitFor();
  await host.selectOption("#winner-0", "0");
  await host.getByRole("button", { name: "Confirm, this is final" }).click();
  await settle(host, host.getByRole("heading", { name: "Where the reward went" }));
  await host.shot("forecast-settled");
  let paid = 0;
  await Promise.all(backers.map(async (page) => {
    await page.reload();
    await page.getByRole("button", { name: "Show my forecast" }).click();
    const line = await page.locator("tr", { has: page.getByRole("cell", { name: "Reward", exact: true }) }).innerText();
    paid += Number(line.replaceAll(",", "").match(/([\d.]+) USDC/)[1]);
    await page.getByRole("button", { name: /^Claim/ }).click();
    await settle(page, page.getByText("You've been paid in full."));
  }));
  assert.ok(Math.abs(paid - 1000) < 0.05, `rewards shown add up to ${paid}`);
  console.log("forecasts settled, and the rewards shown add up to the whole pool");
  await winner.goto(`${SITE}/#/record`);
  await winner.getByRole("button", { name: "Show my record" }).click();
  await mine.first().waitFor();
  console.log("record after the forecast:", (await mine.allInnerTexts()).join(" | "));

  await sponsor.goto(`${SITE}/#/`);
  await sponsor.getByText("Settled", { exact: true }).first().waitFor();
  await sponsor.shot("home");
  await winner.goto(`${SITE}/#/`);
  await winner.getByText("Settled", { exact: true }).first().waitFor();
  await winner.shot("home-phone");
  await noSidewaysScroll(winner, "phone home");
  // The one mistake made on purpose above is logged too.
  assert.deepEqual(problems.filter((p) => !p.includes("Your percentages need to add up to 100.")), []);
  console.log("PASS");
} catch (e) {
  for (const [i, c] of browser.contexts().entries()) for (const p of c.pages()) await p.screenshot({ path: `${SHOTS}fail-${i}.png`, fullPage: true }).catch(() => {});
  console.error(problems.slice(-8).join("\n"));
  console.error(e);
  process.exitCode = 1;
} finally {
  await browser.close();
}
