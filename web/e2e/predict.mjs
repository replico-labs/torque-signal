// Plays two predictions through the website, one in percentage points and one
// in dollars, and checks wallets, withdrawals and refunds. Run e2e/local.sh.
import assert from "node:assert/strict";
import { accounts, browser, noSidewaysScroll, person, problems, rpc, settle, SITE, skip } from "./people.mjs";

const clock = async () => Number((await rpc("eth_getBlockByNumber", ["latest", false])).timestamp) * 1000;
const PHONE = { width: 390, height: 844 };

try {
  const date = await clock().then((now) => (days) => {
    const t = now + days * 86400000;
    return new Date(t - new Date(t).getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  });
  const [sponsor, a, b, c] = await Promise.all([
    person("sponsor", accounts[1]), person("player 1", accounts[2], PHONE), person("player 2", accounts[3]), person("player 3", accounts[4]),
  ]);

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

  // A player opens it and names someone else to answer.
  await a.goto(`${SITE}/#/new`);
  await a.fill("#predict-title", "What share of voters will choose Alpha?");
  await a.fill("#predict-details", "The final count on the voting page.");
  await a.fill("#unit", "%");
  await a.selectOption("#answerer", "wallet");
  await a.fill("#judge", accounts[1]);
  await a.fill("#predict-closes", date(3));
  await a.fill("#answers", date(4));
  await a.fill("#bonus", "40");
  await a.fill("#predict-crowd", "3");
  await a.getByLabel("Score nothing when this many points off").waitFor();
  await a.shot("create-phone");
  await noSidewaysScroll(a, "phone create");
  await a.getByRole("button", { name: "Open the prediction" }).click();
  await settle(a, a.getByRole("heading", { name: "What share of voters will choose Alpha?" }));
  await a.getByRole("heading", { name: "Make your prediction" }).waitFor();
  const url = a.url();
  console.log("prediction opened");

  await sponsor.goto(url);
  await sponsor.getByRole("heading", { name: "You can't play here" }).waitFor();

  await a.fill("#guess", "75");
  await a.getByText("Earns something if the answer is between 65% and 85%.").waitFor();
  const play = async (page, at, guess, stake) => {
    if (page.url() !== at) await page.goto(at);
    await page.fill("#guess", guess);
    await page.fill("#guess-amount", stake);
    await page.getByRole("button", { name: "Place private prediction" }).click();
    await settle(page, page.getByText(/^You predicted /));
  };
  await Promise.all([play(a, url, "75", "100"), play(b, url, "71", "200"), play(c, url, "90", "100")]);
  await b.shot("predict-open");
  await a.shot("predict-played-phone");
  await noSidewaysScroll(a, "phone prediction");
  console.log("three predictions in, and the wallet that answers can't play");

  await skip(4 * 86400 + 60);
  await sponsor.reload();
  await sponsor.fill("#answer", "75");
  await sponsor.getByRole("button", { name: "Post it, this is final" }).click();
  await settle(sponsor, sponsor.getByRole("button", { name: "Count and pay out" }));
  // Anyone can do the counting.
  await c.reload();
  await c.getByRole("button", { name: "Count and pay out" }).click();
  await settle(c, c.getByText("The pot, USDC", { exact: true }));
  await c.getByRole("heading", { name: "The answer is 75%" }).waitFor();
  // Scores 1, 0.6 and 0 on stakes of 100, 200 and 100: 220 parts of a pot of 440.
  const tiles = await c.locator(".story .tiles dd").allInnerTexts();
  assert.deepEqual(tiles, ["3", "440", "55%", "2.00×"]);
  const holds = async (page) => {
    await page.goto(`${SITE}/#/wallet`);
    await page.getByRole("button", { name: "Show balance" }).click();
    return Number((await page.locator(".balances dd").nth(1).filter({ hasText: /^[\d,.]+$/ }).innerText()).replaceAll(",", ""));
  };
  const back = async (page, amount, change) => {
    await page.reload();
    await page.getByRole("button", { name: "Show my prediction" }).click();
    await page.getByRole("cell", { name: `${amount} USDC`, exact: true }).first().waitFor();
    await page.getByRole("cell", { name: `${change} USDC`, exact: true }).waitFor();
    await page.getByRole("button", { name: "Collect my payout" }).click();
    await settle(page, page.getByText("You've been paid in full."));
  };
  const before = await holds(a);
  await a.goto(url);
  await Promise.all([back(a, "200", "+100"), back(b, "240", "+40"), back(c, "0", "−100")]);
  await a.shot("predict-settled-phone");
  await b.shot("predict-settled");
  await noSidewaysScroll(a, "phone settled prediction");
  assert.equal((await holds(a)) - before, 200);
  console.log("closest paid most, and the pot added up");

  await a.fill("#funds-amount", "900");
  await a.getByRole("button", { name: "Make public again" }).click();
  await a.locator(".balances dd", { hasText: /^900$/ }).waitFor();
  await a.shot("wallet-phone");
  await noSidewaysScroll(a, "phone wallet");
  console.log("withdrew to public USDC");

  // Disconnecting lasts through a reload, and connecting again undoes it.
  const account = a.locator("header .account");
  await a.getByRole("button", { name: "Disconnect" }).click();
  await account.waitFor({ state: "detached" });
  await a.reload();
  const again = a.locator("header").getByRole("button", { name: "Connect wallet" });
  await again.waitFor();
  await a.waitForTimeout(500);
  assert.equal(await account.count(), 0);
  await again.click();
  await account.waitFor();
  await a.reload();
  await account.waitFor();
  console.log("disconnect and reconnect work");


  // A number the site can't look up: TVL, answered by the wallet that opened it.
  const later = await clock();
  const on = (days) => { const t = later + days * 86400000; return new Date(t - new Date(t).getTimezoneOffset() * 60000).toISOString().slice(0, 16); };
  await sponsor.goto(`${SITE}/#/new`);
  await sponsor.fill("#predict-title", "What will our TVL be on Friday?");
  await sponsor.fill("#predict-details", "The average on our dashboard from 12:00 to 18:00 UTC.");
  await sponsor.selectOption("#answerer", "wallet");
  await sponsor.fill("#decimals", "0");
  await sponsor.fill("#predict-closes", on(1));
  await sponsor.fill("#answers", on(2));
  await sponsor.fill("#predict-crowd", "3");
  await sponsor.shot("predict-create-named");
  await sponsor.getByRole("button", { name: "Open the prediction" }).click();
  await settle(sponsor, sponsor.getByRole("heading", { name: "What will our TVL be on Friday?" }));
  await sponsor.getByRole("heading", { name: "You can't play here" }).waitFor();
  const tvl = sponsor.url();
  // 5.0B, 5.2B and 7B against 5.2B, with a tenth of the answer as the cutoff.
  await Promise.all([play(a, tvl, "5,000,000,000", "100"), play(b, tvl, "5200000000", "100"), play(c, tvl, "7000000000", "100")]);
  await skip(2 * 86400 + 60);
  await sponsor.reload();
  await sponsor.fill("#answer", "5200000000");
  await sponsor.getByRole("button", { name: "Post it, this is final" }).click();
  await settle(sponsor, sponsor.getByRole("button", { name: "Count and pay out" }));
  await sponsor.getByRole("button", { name: "Count and pay out" }).click();
  await settle(sponsor, sponsor.getByText("The pot, USDC", { exact: true }));
  await sponsor.getByRole("heading", { name: "The answer is 5,200,000,000 USD" }).waitFor();
  // Scores 0.6153 and 1: 300 x 0.6153 / 1.6153 and 300 / 1.6153.
  await Promise.all([back(a, "114.28", "+14.28"), back(b, "185.72", "+85.72"), back(c, "0", "−100")]);
  console.log("a posted answer pays out too");

  // Too few players: once the answer is in, everyone can take their stake back.
  const third = await clock();
  const day = (n) => { const t = third + n * 86400000; return new Date(t - new Date(t).getTimezoneOffset() * 60000).toISOString().slice(0, 16); };
  await sponsor.goto(`${SITE}/#/new`);
  await sponsor.fill("#predict-title", "How many people will come?");
  await sponsor.fill("#unit", "people");
  await sponsor.selectOption("#answerer", "wallet");
  await sponsor.fill("#decimals", "0");
  await sponsor.fill("#predict-closes", day(1));
  await sponsor.fill("#answers", day(2));
  await sponsor.fill("#bonus", "25");
  await sponsor.getByRole("button", { name: "Open the prediction" }).click();
  await settle(sponsor, sponsor.getByRole("heading", { name: "How many people will come?" }));
  await sponsor.getByRole("heading", { name: "You can't play here" }).waitFor();
  const few = sponsor.url();
  await play(b, few, "120", "50");
  await skip(2 * 86400 + 60);
  await sponsor.reload();
  await sponsor.fill("#answer", "118");
  await sponsor.getByRole("button", { name: "Post it, this is final" }).click();
  await settle(sponsor, sponsor.getByText("This prediction was called off."));
  await b.reload();
  await b.getByRole("button", { name: "Take my stake back" }).click();
  await settle(b, b.getByText("You've been paid in full."));
  await sponsor.reload();
  await sponsor.getByRole("button", { name: "Take my bonus back" }).click();
  await sponsor.getByRole("button", { name: "Take my bonus back" }).waitFor({ state: "detached" });
  assert.equal(await sponsor.locator("aside .error").count(), 0);
  console.log("too few players means refunds");

  // The open oracle: a wrong answer is challenged, and two of three council members decide.
  const fourth = await clock();
  const at = (n) => { const t = fourth + n * 86400000; return new Date(t - new Date(t).getTimezoneOffset() * 60000).toISOString().slice(0, 16); };
  await sponsor.goto(`${SITE}/#/new`);
  await sponsor.fill("#predict-title", "How many goals this weekend?");
  await sponsor.selectOption("#group", "sports");
  await sponsor.fill("#unit", "goals");
  await sponsor.fill("#decimals", "0");
  await sponsor.fill("#predict-closes", at(1));
  await sponsor.fill("#answers", at(2));
  await sponsor.fill("#predict-crowd", "3");
  await sponsor.getByRole("button", { name: "Open the prediction" }).click();
  await settle(sponsor, sponsor.getByRole("heading", { name: "How many goals this weekend?" }));
  const goals = sponsor.url();
  await Promise.all([play(a, goals, "30", "100"), play(b, goals, "31", "100"), play(c, goals, "50", "100")]);
  await skip(2 * 86400 + 60);
  const report = async (page, open, number, name) => {
    await page.goto(goals);
    await page.reload();
    if (open) await page.getByText("That's wrong").click();
    await page.fill("#oracle-answer", number);
    await page.fill("#oracle-proof", "https://example.com/results");
    await page.getByRole("button", { name }).click();
  };
  await report(a, false, "30", "Propose it"); // a player can't
  await a.getByText("This wallet played, so it can't decide the answer.").waitFor();
  problems.splice(0, problems.length, ...problems.filter((p) => !p.includes("HasPlayed")));
  await report(sponsor, false, "50", "Propose it");
  await settle(sponsor, sponsor.getByRole("heading", { name: "Proposed: 50 goals" }));
  const d = await person("challenger", accounts[5], PHONE);
  await report(d, true, "30", "Challenge it");
  await settle(d, d.getByRole("heading", { name: "The answer is disputed" }));
  await d.shot("oracle-disputed-phone");
  await noSidewaysScroll(d, "phone dispute");
  for (const seat of [6, 7]) {
    const member = await person(`council ${seat}`, accounts[seat]);
    await member.goto(goals);
    await member.fill("#oracle-answer", "30");
    if (seat === 6) await member.shot("oracle-vote");
    await member.getByRole("button", { name: "Vote" }).click();
    if (seat === 7) await settle(member, member.getByRole("button", { name: "Count and pay out" }));
    else await member.waitForFunction(() => document.querySelector("#oracle-answer")?.value === "");
  }
  await d.reload();
  await d.getByRole("button", { name: "Count and pay out" }).click();
  await settle(d, d.getByRole("heading", { name: "The answer is 30 goals" }));
  await settle(d, d.getByText("The pot, USDC", { exact: true }));
  console.log("a wrong answer was challenged, and the council put it right");

  // Old addresses land on the home page.
  await sponsor.goto(`${SITE}/#/m/0x0000000000000000000000000000000000000001`);
  await sponsor.getByText("Answer: 75%").waitFor();
  await sponsor.shot("home");
  await sponsor.getByRole("button", { name: /^Sports/ }).click();
  await sponsor.getByText("How many goals this weekend?").waitFor();
  assert.equal(await sponsor.locator(".markets li").count(), 1, "only sports are left");
  await a.goto(`${SITE}/`);
  await a.getByText("Answer: 75%").waitFor();
  await a.shot("home-phone");
  await noSidewaysScroll(a, "phone home");
  assert.deepEqual(problems, []);
  console.log("PASS");
} catch (e) {
  for (const [i, ctx] of browser.contexts().entries()) for (const p of ctx.pages()) await p.screenshot({ path: new URL(`./shots/fail-${i}.png`, import.meta.url).pathname, fullPage: true }).catch(() => {});
  console.error(problems.slice(-8).join("\n"));
  console.error(e);
  process.exitCode = 1;
} finally {
  await browser.close();
}
