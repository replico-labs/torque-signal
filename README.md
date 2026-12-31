# Torque Signal

**Know what the crowd believes. Never who said it.**

A sponsor asks a question and locks up a reward. People back an answer with a real, refundable stake. **Which answer they chose, and how much they staked, stays encrypted, even from the sponsor.** The sponsor still gets what they came for: how much money and how many people stand behind each option.

Built on [Zama Protocol](https://www.zama.org) (FHEVM) for BNB Smart Chain testnet. Stakes and rewards are paid in cUSDC, Zama's confidential USDC wrapper.

## Live on BNB Smart Chain testnet

| | Address |
|---|---|
| Factory | [`0xaaD39C488C1ffAdc31f76E061a84ac05a0a74875`](https://testnet.bscscan.com/address/0xaaD39C488C1ffAdc31f76E061a84ac05a0a74875) |
| Market implementation | [`0xaF74470F21b8D5eb6eb49b084e2dB55Ba8e418ee`](https://testnet.bscscan.com/address/0xaF74470F21b8D5eb6eb49b084e2dB55Ba8e418ee) |
| Market analytics | [`0x4a5f81afBe68443203c3193f7E2eCeBAfc6F982C`](https://testnet.bscscan.com/address/0x4a5f81afBe68443203c3193f7E2eCeBAfc6F982C) |
| cUSDC (Zama's cUSDCMock) | [`0xbD875FBC6048461f703691793049Da082CeF9e78`](https://testnet.bscscan.com/address/0xbD875FBC6048461f703691793049Da082CeF9e78) |

## Why it has to be private

Ask a crowd in public and people copy the leader, avoid saying what they think of a colleague's project, or wait to see where the money goes. Ask in private through a normal form and the sponsor sees every answer, and nothing backs it up. Here the answers cost something, can't be copied, and can't be traced back to the person who gave them.

It fits grant rounds, hackathon judging, hiring and roadmap choices, and research surveys. Markets can be public or invite-only.

## Who can see what

| | The backer | The sponsor | Everyone |
|---|---|---|---|
| Which wallets joined, and when | yes | yes | yes |
| A person's option | yes | **never** | **never** |
| A person's stake | yes | **never** | **never** |
| Totals and backers per option, while open | no | in batches of new backers | no |
| Totals and backers per option, after close | yes | yes | yes |
| How many backers staked in each size band | after close | in batches, then after close | after close |
| What the three largest backers hold together | after close, from six backers | same | same |
| Which group an invited wallet is in | yes | yes | yes |
| Totals per group | after close, if every group is big enough | same | same |
| A person's payout | yes | no | no |
| Reward rules, if the sponsor sealed them | when winners are named | yes | when winners are named |

The access rules are enforced by Zama's on-chain access control list, not by this website.

## How it works

1. **Open.** The sponsor sets the options, dates, reward split and smallest group size. The whole reward is locked in the same transaction.
2. **Back.** The option and the amount are encrypted in the browser and sent with one proof. The contract updates *every* option identically, using encrypted selection, so nothing on-chain shows which one changed. A bet that's too small or not covered can't be rejected openly (that would leak it), so it moves nothing, and the site tells the backer by decrypting their own position.
3. **Watch.** The sponsor can refresh their analytics. The contract checks, under encryption, that enough *new* backers have joined since the last refresh. If not, the sponsor gets the old figures again. Refreshes stop for the last quarter of the backing period.
4. **Count.** After closing, anyone can have the totals decrypted and published. The contract accepts them only with signatures from Zama's key management network. If too few people took part, the totals are replaced by zeros before decryption, and everyone is refunded.
5. **Name winners.** The sponsor picks up to five, in order. If the split was sealed, it's opened here and must match the hash fixed at the start.
6. **Get paid.** One encrypted payment holds stake and reward together, so a winner's claim looks like anyone else's.

**Two ways to answer.** In a normal market, people stake on the options they believe in. In a forecast market, each person spreads one stake over every option as percentages that add up to 100, all encrypted. The contract checks the sum and scores each forecast without ever seeing it. The score is the Brier score, which rewards honest percentages: nobody can expect to earn more by reporting something they don't believe. Rewards depend on stake and score together, and always add up to the pool.

**Groups.** The sponsor of an invite-only market can sort wallets into two to four groups, such as teams or roles, and compare them after close.

**The reward split** can go to backers of one or several winning options, to everyone who took part (equally or by stake), or any mix.

**No one can get stuck.** Stakes can be taken back as soon as backing closes. If the sponsor misses the deadline, anyone can release the reward to all backers. If decryption never happens, the market can be called off 30 days later. There is no owner, admin key or upgrade path.

## Analytics

All worked out in the browser from per-option totals and backer counts. Nothing here comes from an individual bet, except a person's own record, which only they can decrypt.

| | Shown as | Who sees it |
|---|---|---|
| Share of money and share of backers, per option | paired bars and a one-line finding | the sponsor in batches while open; everyone after close |
| Where money and people disagree | two dots per option, widest gap first | same |
| Total staked, average per backer, average stake per option | figures and a table | same |
| Conviction index: average stake behind each option, where 100 is the market average (needs 3 backers; not for forecasts) | a bar per option with a line at 100 | same |
| Lead over second place, options in real contention, options per backer | figures | same |
| Probability over time, by money or by backers, and the biggest move | one graph with a line per option and a point per update | the sponsor only |
| Wallets joined, bets placed, turnout for invite-only markets | figures, a running line and bets per hour or day | everyone, at any time |
| Stake sizes: backers in each of six bands, and the band the median falls in | columns and a sentence | the sponsor in batches while open; everyone after close |
| Share of the money held by the three largest backers | a sentence | everyone, after close |
| Results by team or role | paired bars per group | everyone, after close, once anyone asks |
| Winners, their share of the money, and where the reward went | a table with the average paid per backer | everyone, once settled |
| The crowd's track record: how often it was right, accuracy score, calibration | the Record page | everyone |
| Your stake, reward, return and accuracy, per market and overall | the market page and the Record page | only you |

Some of these could point at one person, so the contract limits them under encryption, before anything is decrypted:

- **The median is given as a band**, never as an amount, because an exact median is somebody's stake. The bands start at 1, 2, 5, 10, 25 and 100 times the smallest stake.
- **The three largest stakes are only shown added together**, and only if at least six people took part, so the rest stay hidden too.
- **Groups are shown together or not at all.** If any group that took part is smaller than the sponsor's smallest group size, every group comes out as zeros. Showing the others would give the small one away by subtraction.

The single largest stake is left out on purpose.

## Known limits

- **Single-backer options.** If one person backs an option, its total is their stake. Their name isn't shown, only the amount. The website converts money to cUSDC in rounded thousands, because conversions are public and an exact match would give them away.
- **A sponsor can fake a crowd.** A sponsor who joins with their own wallets can fill most of a batch and narrow down the remaining person. Invite-only doesn't prevent this, since the sponsor writes the list. A larger group size makes it dearer.
- **Forecast markets are smaller.** Up to six options, one winner, one forecast per wallet and about 1.1 million cUSDC per stake, to stay within Zama's limits per transaction.
- **Unanimous results speak for themselves.** If everyone chose the same option, everyone's choice is known.
- **The sponsor decides who won.** They can't take the reward back once anyone has joined, but the choice of winner is trusted.
- **Not audited.** Testnet only.

## Try it locally

You need Node 20+, [Foundry](https://getfoundry.sh) and, for the browser test, Playwright with Chromium.

```bash
cd contracts && npm install && forge test --no-match-path "test/fork/*"
```

```bash
forge test --match-path "test/fork/*"
```

```bash
cd ../web && npm install && npm run e2e
```

The second command replays a full market on a fork of BNB testnet, against the real cUSDCMock and Zama addresses. The third starts a local chain with Zama's cleartext test stack and plays a sponsor and six backers through the website in a real browser. In both, the encryption is simulated by Zama's test tools. `SERVE=1 npm run e2e` leaves the local site running instead.

`web/e2e/live.mjs` plays five short markets through the website on the real testnet, with real encryption: invites, sealed splits, two winners, backers adding options, both analytics rounds, a forecast market with teams, a market called off, one with too few people, and one whose sponsor misses the deadline.

`web/e2e/crowd.mjs` is a load test: it sends a simulated crowd of real testnet wallets into an open market with random encrypted bets, some of them deliberately bad, and checks that every position and the published totals match what was really bet. Its wallets are ours, so its numbers show that the system works, not how many people use it. Our market "Which use case should Torque Signal launch with first?" (`0x5223e8A1705755881a68024f4af1E7703171A703`) includes bets from this test.

## Deploy

```bash
cd contracts && forge script script/Deploy.s.sol --rpc-url bnb_smart_chain_testnet --private-key $PRIVATE_KEY --broadcast
```

Put the printed factory address in `web/.env.production` as `VITE_FACTORY`, then:

```bash
cd web && npm run build
```

`web/dist` is a static site that runs on any host. On Vercel, import the repository and set the root directory to `web`; nothing else needs setting. After changing a contract, run `forge build` and then `node scripts/abi.mjs` in `web`.

## Costs

Worst case, measured in tests: 12 options, four groups and five winners, or six options for forecasts. Zama's limit is 20,000,000 HCU (its unit of encrypted work) per transaction, and 5,000,000 in sequence. BNB Chain's limit is 16.8M gas per transaction.

| Call | Gas | HCU | HCU in sequence |
|---|---|---|---|
| Back, first time | 6.7M | 8.4M | 0.8M |
| Back, adding more | 8.0M | 15.9M | 1.1M |
| Forecast | 4.9M | 14.4M | 1.7M |
| Forecast, after a refused one | 5.3M | 16.9M | 1.7M |
| Refresh analytics | 3.8M | 1.9M | 0.3M |
| Ask for results | 3.9M | 2.2M | 0.4M |
| Ask for results by group | 12.4M | 6.3M | 0.2M |
| Claim | 0.9M | 6.3M | 2.6M |
| Claim, forecast | 0.8M | 3.8M | 2.5M |

## Getting to mainnet

- `@fhevm/solidity` 0.14 already carries the BNB mainnet addresses, and the token is a constructor argument, so the contracts need no code changes.
- An audit comes first, covering the analytics batching and the reward arithmetic in particular.
- The website should reach Zama's relayer through a small backend, to keep an API key off the page.
- A check that backers are distinct people would close the fake-crowd limit above.

## Earlier work

Torque Signal grows out of our earlier private opportunity markets on Ethereum Sepolia, in [Spaces](https://github.com/replico-labs/spaces). The contracts and website here were written new for BNB Smart Chain: per-option analytics, sealed and multi-winner rewards, invite-only markets, cUSDC and the refund guarantees are all new. The look comes from our other product, [Torque Markets](https://torquemarkets.xyz).

## Layout

- `contracts/src/OpportunityMarketV2.sol`: one market: setup, backing, naming winners, payouts
- `contracts/src/MarketAnalytics.sol`: its other half: forecasts, analytics, results and groups. It's separate because one contract would pass the size limit. Its address is fixed at deployment
- `contracts/src/MarketBase.sol`: the storage and bookkeeping they share
- `contracts/src/OpportunityMarketV2Factory.sol`: opens markets and lists them
- `contracts/test`: 50 tests, including ones that fuzz that payouts never exceed the pool, in both kinds of market
- `web/src`: the website (React, viem, Zama SDK)
