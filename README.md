# Torque Signal

**Predict the exact number. The closest get the most, and nobody can copy you.**

Players put a stake behind one exact number: a price, a TVL, a trading volume. When the answer is in, the pot is shared by how close each player was and how much they staked. **Every number and every stake stays encrypted**, before and after, even from whoever opened the prediction.

Built on [Zama Protocol](https://www.zama.org) (FHEVM) for BNB Smart Chain testnet. Stakes and payouts are in cUSDC, Zama's confidential USDC wrapper.

## Live on BNB Smart Chain testnet

| | Address |
|---|---|
| Factory | [`0xda937cF2767e7C85839943679f5035308845cb11`](https://testnet.bscscan.com/address/0xda937cF2767e7C85839943679f5035308845cb11) |
| Market implementation | [`0x63dEbb979350C582cbb60DCC2aD9f67fc24c59E2`](https://testnet.bscscan.com/address/0x63dEbb979350C582cbb60DCC2aD9f67fc24c59E2) |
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
| **Any other number**, such as TVL or volume | a wallet named when the prediction opens, which can't play | that wallet |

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

`web/e2e/predict-live.mjs` plays one on the real testnet with real encryption: it settles by a live Chainlink price, then decrypts every payout and compares it with the formula.

## Deploy

```bash
cd contracts && forge script script/DeployPrecision.s.sol --rpc-url bnb_smart_chain_testnet --private-key $PRIVATE_KEY --broadcast
```

Put the printed factory address in `web/.env.production` as `VITE_PRECISION`, then:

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
- `contracts/src/OpportunityMarketV2.sol`, `MarketAnalytics.sol`, `MarketBase.sol`, `OpportunityMarketV2Factory.sol`: the earlier opportunity markets
- `contracts/test`: 69 tests, 19 of them for predictions
- `web/src`: the website (React, viem, Zama SDK)
