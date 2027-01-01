// Sells a prediction through the website, without either side seeing the
// other's figures, and checks who is paid what. TEST=trade bash e2e/local.sh
import assert from "node:assert/strict";
import { accounts, browser, noSidewaysScroll, person, problems, rpc, settle, SITE, skip } from "./people.mjs";

try {
  const now = Number((await rpc("eth_getBlockByNumber", ["latest", false])).timestamp) * 1000;
  const date = (days) => { const t = now + days * 86400000; return new Date(t - new Date(t).getTimezoneOffset() * 60000).toISOString().slice(0, 16); };
  const [sponsor, a, b, c, buyer] = await Promise.all([
    person("sponsor", accounts[1]), person("seller", accounts[2], { width: 390, height: 844 }), person("player 2", accounts[3]), person("player 3", accounts[4]), person("buyer", accounts[5]),
  ]);
  const holds = async (page) => {
    await page.goto(`${SITE}/#/wallet`);
    await page.getByRole("button", { name: "Show balance" }).click();
    return Number((await page.locator(".balances dd").nth(1).filter({ hasText: /^[\d,.]+$/ }).innerText()).replaceAll(",", ""));
  };

  await sponsor.goto(`${SITE}/#/new`);
  await sponsor.fill("#predict-title", "How many goals this weekend?");
  await sponsor.selectOption("#group", "sports");
  await sponsor.fill("#unit", "goals");
  await sponsor.fill("#decimals", "0");
  await sponsor.selectOption("#answerer", "wallet");
  await sponsor.fill("#predict-closes", date(1));
  await sponsor.fill("#answers", date(2));
  await sponsor.fill("#cutoff", "50");
  await sponsor.fill("#predict-crowd", "3");
  await sponsor.getByRole("button", { name: "Open the prediction" }).click();
  await settle(sponsor, sponsor.getByRole("heading", { name: "How many goals this weekend?" }));
  const url = sponsor.url();
  await Promise.all([[a, "30", "100"], [b, "34", "100"], [c, "50", "100"]].map(async ([page, guess, stake]) => {
    await page.goto(url);
    await page.fill("#guess", guess);
    await page.fill("#guess-amount", stake);
    await page.getByRole("button", { name: "Place private prediction" }).click();
    await settle(page, page.getByText(/^You predicted /));
  }));
  await a.getByText("Once predictions close, you can sell yours").waitFor();
  await skip(86400 + 60);

  await a.reload();
  await a.fill("[id^=ask-]", "1.15");
  await a.getByRole("button", { name: "Put it up for sale" }).click();
  await settle(a, a.getByText("No offers yet."));
  const sellerHad = await holds(a);
  await a.goto(url);

  const offer = async (low, high, price, deposit) => {
    await buyer.goto(url);
    await buyer.reload();
    await buyer.fill("#buy-low", low);
    await buyer.fill("#buy-high", high);
    await buyer.fill("#buy-price", price);
    await buyer.fill("#buy-deposit", deposit);
    await buyer.getByRole("button", { name: "Make a sealed offer" }).click();
    await settle(buyer, buyer.getByText("Your offer is in."));
  };
  const attempt = async (says) => {
    await a.reload();
    await a.getByRole("button", { name: "Try this offer" }).click();
    await settle(a, a.getByText(says));
  };
  // Outside the range: nothing moves. The first deposit also brings in test money.
  await offer("40", "60", "1.30", "1000");
  await buyer.shot("trade-offer");
  await attempt("It didn't match, so you still have your prediction.");
  assert.equal(await holds(a), sellerHad);
  assert.equal(await holds(buyer), 1000, "the whole deposit came back");
  console.log("a range that misses changes nothing");

  // An offer can be taken back.
  await offer("25", "35", "1.30", "300");
  await buyer.getByRole("button", { name: "Take my deposit back" }).click();
  await settle(buyer, buyer.getByText("Your deposit is back in your private balance."));
  assert.equal(await holds(buyer), 1000);

  // 1.15 meets 1.30 at 1.225, for a stake of 100.
  await offer("25", "35", "1.30", "300");
  await a.goto(url);
  await a.reload();
  await a.getByText(/^Sealed offer from/).waitFor();
  await a.shot("trade-seller-phone");
  await noSidewaysScroll(a, "phone trade");
  await attempt("Sold for 122.5 USDC.");
  assert.equal((await holds(a)) - sellerHad, 122.5);
  assert.equal(await holds(buyer), 877.5);
  await buyer.goto(url);
  await buyer.getByRole("button", { name: "Show how it went" }).last().click();
  await settle(buyer, buyer.getByText("Bought for 122.5 USDC"));
  await buyer.getByRole("button", { name: "Show what I bought" }).last().click();
  await settle(buyer, buyer.getByRole("cell", { name: "30 goals" }));
  // Only what holds something can be sold on.
  assert.equal(await buyer.getByRole("heading", { name: /^Sell bet/ }).count(), 1);
  await buyer.shot("trade-bought");
  console.log("a match sells it at the middle price");

  await skip(86400);
  await sponsor.reload();
  await sponsor.fill("#answer", "30");
  await sponsor.getByRole("button", { name: "Post it, this is final" }).click();
  await settle(sponsor, sponsor.getByRole("button", { name: "Count and pay out" }));
  await sponsor.getByRole("button", { name: "Count and pay out" }).click();
  await settle(sponsor, sponsor.getByText("The pot, USDC", { exact: true }));
  // Half of 30 is the reach: scores 1, 0.7333 and 0, so the best gets 300 / 1.7333.
  await buyer.reload();
  await buyer.getByRole("button", { name: "Show what I bought" }).last().click();
  await settle(buyer, buyer.getByRole("cell", { name: "173.08 USDC" }));
  await buyer.getByRole("button", { name: "Collect its payout" }).last().click();
  await settle(buyer, buyer.getByText("You've been paid in full."));
  assert.equal(await holds(buyer), 1050.58);
  await a.goto(url);
  await a.reload();
  await a.getByRole("button", { name: "Show my prediction" }).click();
  await settle(a, a.getByText("You sold it, so its payout belongs to the buyer."));
  console.log("the buyer gets the payout, and the seller is told why they don't");
  assert.deepEqual(problems, []);
  console.log("PASS");
} catch (e) {
  for (const [i, ctx] of browser.contexts().entries()) for (const p of ctx.pages()) await p.screenshot({ path: new URL(`./shots/fail-trade-${i}.png`, import.meta.url).pathname, fullPage: true }).catch(() => {});
  console.error(problems.slice(-8).join("\n"));
  console.error(e);
  process.exitCode = 1;
} finally { await browser.close(); }
