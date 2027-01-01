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
    if (page === b) await b.shot("tab-place");
    await page.getByRole("button", { name: "Place bet" }).click();
    await settle(page, page.getByText(/^You bet /));
  }));
  await a.getByRole("tab", { name: "Sell bet" }).click();
  await a.getByText(/^Selling opens when betting closes/).waitFor();
  await skip(86400 + 60);

  await a.reload();
  await a.fill("#ask", "115");
  await a.shot("tab-sell");
  await a.getByRole("button", { name: "Put up for sale" }).click();
  await settle(a, a.getByText("No offers yet."));
  const sellerHad = await holds(a);
  await a.goto(url);

  const tab = (page, name) => page.getByRole("tab", { name }).click();
  const offer = async (low, high, price, deposit) => {
    await buyer.goto(url);
    await buyer.reload();
    await buyer.fill("#buy-low", low);
    await buyer.fill("#buy-high", high);
    await buyer.fill("#buy-price", price);
    await buyer.fill("#buy-budget", deposit);
    await buyer.shot("tab-buy");
    await buyer.getByRole("button", { name: "Send offer" }).click();
    await settle(buyer, buyer.getByText("Offer sent."));
  };
  const attempt = async (says) => {
    await a.reload();
    await a.getByRole("button", { name: "Try it" }).click();
    await settle(a, a.getByText(says));
  };
  // Outside the range: nothing moves. The first deposit also brings in test money.
  await offer("40", "60", "1.30", "1000");
  await attempt("No match, so you still have your bet.");
  assert.equal(await holds(a), sellerHad);
  assert.equal(await holds(buyer), 1000, "the whole deposit came back");
  console.log("a range that misses changes nothing");

  // An offer can be taken back.
  await offer("25", "35", "1.30", "300");
  await tab(buyer, "History & orders");
  await buyer.getByRole("button", { name: "Cancel" }).click();
  await settle(buyer, buyer.getByText("Your money is back in your private balance."));
  assert.equal(await holds(buyer), 1000);

  // 1.15 meets 1.30 at 1.225, for a stake of 100.
  await offer("25", "35", "1.30", "300");
  await a.goto(url);
  await a.reload();
  await a.getByText(/^Offer from/).waitFor();
  await a.shot("tab-sell-offer");
  await noSidewaysScroll(a, "phone trade");
  await attempt("Sold for 122.5 USDC.");
  assert.equal((await holds(a)) - sellerHad, 122.5);
  assert.equal(await holds(buyer), 877.5);
  await buyer.goto(url);
  await tab(buyer, "History & orders");
  await buyer.getByRole("button", { name: "Show my numbers" }).click();
  const row = (page, text) => page.locator(".rows li", { hasText: text });
  await settle(buyer, row(buyer, "30 goals").filter({ hasText: "100 USDC" }));
  assert.deepEqual(await buyer.locator(".rows").nth(1).locator("li div:first-child span").allInnerTexts(), ["Bought", "Cancelled", "No match"]);
  await row(buyer, "122.5 USDC").waitFor();
  // Only what holds something is shown.
  assert.equal(await buyer.locator(".rows").first().locator("li").count(), 1);
  await buyer.shot("tab-history");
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
  await buyer.getByRole("button", { name: "Show my numbers" }).click();
  await settle(buyer, row(buyer, "173.08 USDC"));
  await buyer.getByRole("button", { name: "Collect payout" }).click();
  await settle(buyer, buyer.getByText("Paid in full"));
  assert.equal(await holds(buyer), 1050.58);
  await a.goto(url);
  await a.reload();
  await a.getByRole("button", { name: "Show my numbers" }).click();
  await settle(a, a.getByText("Sold. Its payout belongs to the buyer."));
  console.log("the buyer gets the payout, and the seller is told why they don't");
  assert.deepEqual(problems, []);
  console.log("PASS");
} catch (e) {
  for (const [i, ctx] of browser.contexts().entries()) for (const p of ctx.pages()) await p.screenshot({ path: new URL(`./shots/fail-trade-${i}.png`, import.meta.url).pathname, fullPage: true }).catch(() => {});
  console.error(problems.slice(-8).join("\n"));
  console.error(e);
  process.exitCode = 1;
} finally { await browser.close(); }
