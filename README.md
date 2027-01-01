# Torque Signal

**Predict the exact number. The closest get the most, and nobody can copy you.**

Players put a stake behind one exact number: a price, a TVL, a trading volume. When the answer is in, the pot is shared by how close each player was and how much they staked. **Every number and every stake stays encrypted**, before and after, even from whoever opened the prediction.

Built on [Zama Protocol](https://www.zama.org) (FHEVM) for BNB Smart Chain testnet. Stakes and payouts are in cUSDC, Zama's confidential USDC wrapper.

## Live on BNB Smart Chain testnet

| | Address |
|---|---|
| Factory | [`0x8c6E29b03f6b361Fc72f0a7A6cC12398905E974F`](https://testnet.bscscan.com/address/0x8c6E29b03f6b361Fc72f0a7A6cC12398905E974F) |
| Market implementation | [`0xE413D22e8907E41554fb8DcE34028B77De2B4d9B`](https://testnet.bscscan.com/address/0xE413D22e8907E41554fb8DcE34028B77De2B4d9B) |
| Answer oracle | [`0xc727aF686a1721346E2715bf147D8777668E2433`](https://testnet.bscscan.com/address/0xc727aF686a1721346E2715bf147D8777668E2433) |
| cUSDC (Zama's cUSDCMock) | [`0xbD875FBC6048461f703691793049Da082CeF9e78`](https://testnet.bscscan.com/address/0xbD875FBC6048461f703691793049Da082CeF9e78) |

## Why it has to be private

If predictions are public, the best move is to wait, watch the players who are usually right, and copy their number. That dilutes the people who did the work and makes everyone's guess less honest. Here there's nothing to copy: the chain shows who played and when, and only encrypted values besides.

## How the pot is shared

```
score  = 1 - distance from the answer / cutoff   (never below 0)
payout = pot x (stake x score) / everyone's (stake x score)
```

The pot is every stake plus anything the creator adds. All of it goes to the players; there's no fee. **A stake can be lost.** There's no price to set: when many people are right, each earns less.

For example, with a cutoff of 10 points, an answer of 75% and 40 USDC added by the creator:

| Predicted | Staked | Score | Gets back |
|---|---|---|---|
| 75% | 100 | 100% | 200 |
| 71% | 200 | 60% | 240 |
| 90% | 100 | 0% | 0 |

## Where the answer comes from

| The number | Who supplies it | Who is trusted |
|---|---|---|
| **A price** (BNB or BTC in USD on the site) | the first Chainlink round at or after the agreed time; anyone can submit it and the contract checks it. Testnet feeds can take half an hour to update | Chainlink |
| **Any other number**, through the open oracle | anyone who didn't play proposes it, and others can challenge it | that someone checks, and the council if they disagree |
| **Any other number**, the simple way | a wallet named when the prediction opens, which can't play | that wallet |

### The open oracle

`AnswerOracle` brings in numbers no price feed carries: TVL, trading volume, exchange rates, sports results, election shares.

1. Once the answer is due, anyone proposes it with a link to the source and a deposit of 100 test USDC.
2. For one hour, anyone can challenge it with a different number and the same deposit.
3. **No challenge:** it's final, and the deposit goes back.
4. **Challenged:** a council votes on the right number. Whoever was wrong loses their deposit to the other.
5. **No decision in time:** both deposits go back and every player is refunded.

A wallet that played can't propose or vote, and nobody votes on their own dispute. The council's members are fixed when the oracle is deployed, and more than half must agree. **On testnet it's a single wallet of ours for now**, so disputes are only as neutral as we are.

### Sealed trading

Between the close of predictions and the time the answer is taken, a player can sell their prediction to someone who can't see it. By then nobody can enter any more, so a number can't be copied.

1. The seller lists it with an encrypted lowest price, for each USDC staked.
2. A buyer makes an encrypted offer: their highest price, the range of numbers they'd take, and a deposit.
3. The seller picks an offer to try. Under encryption, the contract checks that the number is in the range, the buyer's price covers the seller's, and the deposit covers the cost.
4. If all three hold, the stake moves to the buyer at the price halfway between the two. If not, the deposit goes back and the seller keeps the prediction.

The same transfers happen either way, one of them possibly of nothing, so the contract and everyone watching can't tell whether it matched. Each offer can be tried once, and only by the seller, so nobody can search for a number on their own. Example: an ask of 1.15 meets a bid of 1.30 at 1.225, so a stake of 100 sells for 122.50.

### The bot

`web/bot/run.mjs` keeps predictions going. It opens the next one for everything listed in `web/bot/sources.mjs`, proposes answers from the source, challenges proposals that don't match it, and finishes the counting. It keeps no files, so it can stop and carry on anywhere.

| Group | What it asks | Source |
|---|---|---|
| **Crypto** | prices of BNB, BTC, ETH, XRP, DOGE, ADA, LINK, LTC, DOT and CAKE | Chainlink, no oracle needed |
| | price of SOL; TVL of five chains, Aave and Lido; exchange volume; PancakeSwap and Uniswap fees | DefiLlama |
| **Stocks** | closing price of Apple, Nvidia, Tesla, Microsoft, Amazon, Google, Meta and Coinbase | Chainlink on BNB Chain mainnet |
| **FX** | the dollar in naira, cedis, shillings, rand, Egyptian pounds, yen, rupees and reais; the euro and pound in dollars | currency-api open dataset |
| **Weather** | highest temperature in Lagos, Nairobi, Cairo, Johannesburg, London, Dubai, New York and Sydney | Open-Meteo |
| | earthquakes of 4.5 or stronger | US Geological Survey |
| **Tech** | downloads of viem, React, TypeScript and OpenAI's library | npm |
| **Sports** | goals, corners and yellow cards in big Premier League, La Liga, Serie A and Bundesliga matches | football-data.co.uk |

BNB, BTC, ETH and SOL prices are asked daily, and matches as they're listed, usually a few days ahead. The rest are weekly, on different days. Groups come from the prediction's own details, so whoever opens one chooses its group.

```bash
cd web && node bot/run.mjs --check
```

That reads every source without a wallet. `--dry` shows what it would do. With `BOT_KEY` set it does one round, and `--every=15` repeats every 15 minutes.

`.github/workflows/bot.yml` runs it on GitHub. It asks for every half hour, but GitHub often starts it only every few hours, so each run stays for 80 minutes, enough to propose an answer and make it final. To turn it on, add a repository secret `BOT_KEY` (the key of a new wallet holding only a little test BNB) and a repository variable `BOT` set to `on`. Do this in one repository only. Opening a prediction costs about 0.00007 BNB. The whole list is roughly 70 to 100 predictions a week, so plan for about 0.02 test BNB a week with settling. When it runs low, the bot stops opening and keeps the rest for paying out. GitHub pauses schedules after 60 days without a commit.

To measure something else, add an entry to `sources.mjs`. Use sources that keep their history, so anyone can check the answer later.

## Who can see what

| | The player | Everyone else, including the creator |
|---|---|---|
| Which wallets played, and when | yes | yes |
| A person's number | yes | **never** |
| A person's stake | yes | **never** |
| A person's payout | yes | **never** |
| The answer | yes | yes |
| Players, pot and total points | once counted | once counted |

The access rules are enforced by Zama's on-chain access control list, not by this website.

## How it works

1. **Open.** The creator sets the question, the source of the answer, the dates, the cutoff, the stake limits and the fewest players. Any bonus is locked in the same transaction.
2. **Predict.** The number and the stake are encrypted in the browser and sent with one proof. An entry outside the limits, or not covered by the balance, can't be rejected openly (that would leak it), so it moves nothing, and the site tells the player by decrypting their own position.
3. **Answer.** Anyone brings in the Chainlink price, or the named wallet posts the number.
4. **Count.** Everyone is scored under encryption, five players per transaction. Anyone can do it. Only the number of players, the pot and the sum of points are then decrypted, and the contract accepts them only with signatures from Zama's key management network.
5. **Get paid.** Each payout is one encrypted transfer, so a win and a loss look the same from outside.

**No one can get stuck.** If too few people played, nobody was close enough to score, or no answer came in time, everyone gets their whole stake back. If counting never finishes, anyone can release the stakes seven days after the deadline. There is no owner, admin key or upgrade path.

## Known limits

- **A named wallet can lie** or stay silent. Silence means refunds; a lie doesn't.
- **A trade that matches tells each side the other's price,** because they meet halfway. Who tried to trade with whom is public, and what a seller does next can hint at whether it worked.
- **Buyers take a risk they can't fully see.** The pot and everyone else's numbers are hidden too. If the prediction is called off, a buyer gets the stake back, not the price they paid.
- **News can arrive while trading is open,** during a match for example. A short-lived offer limits what a seller can do with it.
- **The open oracle needs someone watching.** A wrong answer nobody challenges within the hour becomes final. The bot watches only the predictions it opened.
- **A council can be wrong, slow or biased.** Someone about to lose could also raise a dispute hoping the council won't decide in time, which would refund everyone.
- **The oracle can't link wallets.** Someone can play from one and propose or vote from another.
- **A price can be pushed** around the agreed time.
- **Small games say more.** With three players, two of them comparing notes can work out the third's stake and score from the totals.
- **Converting money is public.** The website converts to cUSDC in rounded thousands, because an exact match would give a stake away.
- **One person can play with several wallets.** It gains them nothing by itself, since payouts are proportional to stake, but it does get round the largest stake.
- **Not audited.** Testnet only.

## Try it locally

You need Node 20+, [Foundry](https://getfoundry.sh) and, for the browser test, Playwright with Chromium.

```bash
cd contracts && npm install && forge test --no-match-path "test/fork/*"
```

```bash
cd ../web && npm install && npm run e2e
```

The second command starts a local chain with Zama's cleartext test stack, which simulates the encryption, and plays whole predictions through the website in a real browser. `SERVE=1 npm run e2e` leaves the local site running instead.

`TEST=trade npm run e2e` does the same for sealed trading, and `web/e2e/trade-live.mjs` makes a trade on the real testnet. `web/e2e/predict-live.mjs` plays one on the real testnet with real encryption: it settles by a live Chainlink price, then decrypts every payout and compares it with the formula.

## Deploy

```bash
cd contracts && forge script script/DeployPrecision.s.sol --rpc-url bnb_smart_chain_testnet --private-key $PRIVATE_KEY --broadcast
```

```bash
PRECISION=0x… COUNCIL=0x…,0x…,0x… THRESHOLD=2 forge script script/DeployOracle.s.sol --rpc-url bnb_smart_chain_testnet --private-key $PRIVATE_KEY --broadcast
```

Put the printed factory and oracle addresses in `web/.env.production` as `VITE_PRECISION` and `VITE_ORACLE`, then:

```bash
cd web && npm run build
```

`web/dist` is a static site that runs on any host. On Vercel, import the repository and set the root directory to `web`; nothing else needs setting. After changing a contract, run `forge build` and then `node scripts/abi.mjs` in `web`.

## Costs

Average gas on testnet. BNB Chain's limit is 16.8M per transaction.

| Call | Gas |
|---|---|
| Open a prediction | 1.0M |
| Predict | 1.1M |
| Bring in the price | 0.1M |
| Score a batch of players | 1.4M for four |
| Publish the pot | 0.4M |
| Claim | 0.5M |

## Where this came from

Torque Signal began as private opportunity markets: a sponsor asks a question, people back an answer in private, and the sponsor sees only totals. We moved to precision markets because they give privacy a clearer job. The earlier contracts are still in this repository and on testnet, and the factory above can still settle a prediction from one of their results, but the website no longer uses them. The look comes from our other product, [Torque Markets](https://torquemarkets.xyz).

## Layout

- `contracts/src/PrecisionMarket.sol`: one prediction: entries, answer, scoring, payouts
- `contracts/src/PrecisionMarketFactory.sol`: opens them and lists them
- `contracts/src/AnswerOracle.sol`: proposals, challenges and the council
- `contracts/src/OpportunityMarketV2.sol`, `MarketAnalytics.sol`, `MarketBase.sol`, `OpportunityMarketV2Factory.sol`: the earlier opportunity markets
- `contracts/test`: 90 tests, 40 of them for predictions, trading and the oracle
- `web/bot`: the bot and what it measures
- `web/src`: the website (React, viem, Zama SDK)
