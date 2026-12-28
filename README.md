# Torque Signal

**Know what the crowd believes. Never who said it.**

A sponsor asks a question and locks up a reward. People back an answer with a real, refundable stake. **Which answer they chose, and how much they staked, stays encrypted, even from the sponsor.** The sponsor still gets what they came for: how much money and how many people stand behind each option.

Built on [Zama Protocol](https://www.zama.org) (FHEVM) for BNB Smart Chain testnet. Stakes and rewards are paid in cUSDC, Zama's confidential USDC wrapper.

## Live on BNB Smart Chain testnet

| | Address |
|---|---|
| Factory | [`0xE989037a94e0724cB0d8e50aF9A24be0e860857F`](https://testnet.bscscan.com/address/0xE989037a94e0724cB0d8e50aF9A24be0e860857F) |
| Market implementation | [`0xd74a2014c53aAF947eDd2c5Dd9C522ef656ce33E`](https://testnet.bscscan.com/address/0xd74a2014c53aAF947eDd2c5Dd9C522ef656ce33E) |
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

**The reward split** can go to backers of one or several winning options, to everyone who took part (equally or by stake), or any mix.

**No one can get stuck.** Stakes can be taken back as soon as backing closes. If the sponsor misses the deadline, anyone can release the reward to all backers. If decryption never happens, the market can be called off 30 days later. There is no owner, admin key or upgrade path.

## Analytics

All worked out in the browser from per-option totals and backer counts. Nothing here comes from an individual bet, except a person's own record, which only they can decrypt.

| | Shown as | Who sees it |
|---|---|---|
| Share of money and share of backers, per option | paired bars and a one-line finding | the sponsor in batches while open; everyone after close |
| Where money and people disagree | two dots per option, widest gap first | same |
| Total staked, average per backer, average stake per option | figures and a table | same |
| Lead over second place, options in real contention, options per backer | figures | same |
| How each option's share moved, and the biggest move | a line per option | the sponsor only |
| Wallets joined, bets placed, turnout for invite-only markets | figures, a running line and bets per hour or day | everyone, at any time |
| Winners, their share of the money, and where the reward went | a table with the average paid per backer | everyone, once settled |
| The crowd's track record: how often it was right, accuracy score, calibration | the Record page | everyone |
| Your stake, reward, return and accuracy, per market and overall | the market page and the Record page | only you |

Left out on purpose: the largest stake, the median, and how concentrated the money is, because each says something about one person. Stake sizes don't appear on-chain at all, so there's no histogram of them. Results by team or role aren't built; opening one invite-only market per group does the same job today.

## Known limits

- **Single-backer options.** If one person backs an option, its total is their stake. Their name isn't shown, only the amount. The website converts money to cUSDC in rounded thousands, because conversions are public and an exact match would give them away.
- **A sponsor can fake a crowd.** A sponsor who joins with their own wallets can fill most of a batch and narrow down the remaining person. Invite-only doesn't prevent this, since the sponsor writes the list. A larger group size makes it dearer.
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

`web/e2e/live.mjs` plays four short markets through the website on the real testnet, with real encryption: invites, sealed splits, two winners, backers adding options, both analytics rounds, a market called off, one with too few people, and one whose sponsor misses the deadline.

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

Worst case, measured with 12 options and 5 winners. Zama's limit is 20,000,000 HCU (its unit of encrypted work) per transaction, and 5,000,000 in sequence.

| Call | Gas | HCU | HCU in sequence |
|---|---|---|---|
| Back, first time | 4.7M | 6.1M | 1.5M |
| Back, adding more | 5.1M | 8.9M | 3.5M |
| Refresh analytics | 3.0M | 1.6M | 3.6M |
| Ask for results | 2.9M | 1.5M | 3.5M |
| Claim | 0.7M | 6.3M | 4.2M |

## Getting to mainnet

- `@fhevm/solidity` 0.14 already carries the BNB mainnet addresses, and the token is a constructor argument, so the contracts need no code changes.
- An audit comes first, covering the analytics batching and the reward arithmetic in particular.
- The website should reach Zama's relayer through a small backend, to keep an API key off the page.
- A check that backers are distinct people would close the fake-crowd limit above.

## Earlier work

Torque Signal grows out of our earlier private opportunity markets on Ethereum Sepolia, in [Spaces](https://github.com/replico-labs/spaces). The contracts and website here were written new for BNB Smart Chain: per-option analytics, sealed and multi-winner rewards, invite-only markets, cUSDC and the refund guarantees are all new. The look comes from our other product, [Torque Markets](https://torquemarkets.xyz).

## Layout

- `contracts/src/OpportunityMarketV2.sol`: one market
- `contracts/src/OpportunityMarketV2Factory.sol`: opens markets and lists them
- `contracts/test`: 35 tests, including one that fuzzes that payouts never exceed the pool
- `web/src`: the website (React, viem, Zama SDK)
