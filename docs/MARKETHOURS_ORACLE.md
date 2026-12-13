# MarketHoursOracle: a Morpho oracle that stops pricing while the stock market is shut

`src/adapters/MarketHoursOracle.sol`. MIT. One contract per market, no funds, no admin beyond an optional
one-way off switch.

## The problem, on Morpho X Layer today

Each of Morpho's xStock/USDC markets on X Layer prices its collateral from a single Chainlink
"wXXX-USD (Calculated)" feed. The feed follows the stock, so it stops when the stock's venue shuts: from about
01:00 UTC Saturday to 01:00 UTC Monday every week, and longer over holidays. The token does not stop. It keeps
trading on X Layer, and while the issuer is shut nothing holds it to the frozen number.

For those hours a market will open new debt, or release collateral, at a price everyone knows is out of date. The
lender only finds out what the collateral was worth at the reopen, when the feed moves in one step.

## Replayed against the eight live markets

`script/morpho/replay.py` replays the rule below over every second of the eight markets' history: from their
creation (4 Nov 2026; wAAPLx 5 Nov) to block 78,418,450 (Sun 13 Dec 2026, 18:44:46 UTC, during a closure). It
uses only public data:

- every Morpho event for the eight markets, read from chain logs;
- every Chainlink round;
- MarketClock's own views, sampled every 100 blocks, with each change found to the exact block.

The output is [`artifacts/morpho-replay/replay-20261213.json`](../artifacts/morpho-replay/replay-20261213.json),
with every transaction listed.

**1,732 transactions would have reverted:** 1,554 borrows ($2,997,782) and 178 collateral withdrawals from
positions with debt ($185,230). They came from 345 wallets.

| Closure (UTC) | Borrows | USD | Collateral withdrawals | USD | Wallets |
|---|---:|---:|---:|---:|---:|
| Weekend, Sat 21 – Mon 23 Nov | 72 | 753,836 | 11 | 4 | 21 |
| Thanksgiving, 26–27 Nov | 24 | 162,408 | 5 | 897 | 22 |
| Black Friday early close, 27 Nov afternoon | 3 | 80,010 | 1 | 29 | 3 |
| Weekend, 27–30 Nov | 70 | 527,396 | 9 | 75,738 | 40 |
| Weekday nights, 30 Nov – 3 Dec (5 of 6 under rule 2) | 4 | 56,300 | 2 | 51,215 | 6 |
| Weekend, 5–7 Dec | 106 | 391,458 | 125 | 54,163 | 34 |
| Weekday night, 8 Dec (rule 2) | 9 | 1,488 | 0 | 0 | 3 |
| Weekend, Sat 12 Dec – Sun 13 Dec 18:44 (still shut) | 1,266 | 1,024,886 | 25 | 3,185 | 258 |
| **Total** | **1,554** | **2,997,782** | **178** | **185,230** | **345** |

USD is rounded to the dollar, so a column can differ from its total by $1. Borrows are counted at $1 per USDC.
Collateral is valued at the feed's price at the time, which during a closure is the frozen one. The table doesn't
claim anyone lost money; it counts what the oracle would have stopped.

This weekend, 1,240 of the 1,291 refused transactions came through one contract,
`0xcd82c53a71398de427c7f664f15e9b41d0be0ccb`. It borrows on behalf of its users (235 wallets this weekend) and
isn't verified on Sourcify.

What the rule would not have stopped:

- **Liquidations.** All 11 in the window happened while the oracle would have priced.
- **Risk-reducing actions.** During refused hours there were 1,552 repays and 7,187 collateral deposits, and none
  of them read the price.
- **The reopen.** After every weekend in the window, the oracle would have priced again at the feed's first
  update, at most 76 s after MarketClock saw the venue open (36 reopens measured).

Limits of the replay:

- MarketClock watched wNVDAx and wAAPLx from 4 Nov, and the other six from 14:27 UTC on Sat 21 Nov. Before that,
  those six count as priced. Once watching, MarketClock's attestation was never more than 30 minutes old.
- The Morpho API's transaction list was not used for the counts. It matched the chain exactly for seven markets,
  but for wSPYx it stopped at 05:12 UTC on 8 Dec while the market kept trading. It was missing 10,254 wSPYx events.

### Rule 2 at 60 minutes is too tight for two feeds

15 of the refusals ($109,253) came from rule 2, with MarketClock saying open and the feed 60–101 minutes behind:
14 in wSPYx during the overnight session and 1 in wAAPLx after hours. The wSPYx and wAAPLx feeds go quiet for over
an hour on some nights while their venue is open. Over the window there were 34 such gaps in wAAPLx (the
longest 197.6 min), 14 in wSPYx (110.1 min), 2 in wTSLAx (107.6 min) and 1 in wQQQx (61.0 min).

A `STALE_WHEN_OPEN` of 4 hours (14,400 s) is longer than every one of those gaps. It would have refused none of
the 15, and it still covers the reopen, where the feed is about 48 hours old. The eight reference oracles below
were deployed with 60 minutes and are immutable. A curator who wants 4 hours deploys a new one, which costs about
0.00002 OKB.

## What the oracle does

It wraps the market's existing oracle (`BASE`). When it answers, the answer is `BASE.price()`, bit for bit. It
refuses (reverts) only when [MarketClock](MARKETCLOCK.md) is watching the token (its attestation is under 30
minutes old) and one of these holds:

| Rule | MarketClock says | Chainlink feed | Reverts with |
|---|---|---|---|
| 1 | shut: `CLOSED`, a zero primary cap, or an issuer halt | no update for `STALE_WHEN_SHUT` (15 min) | `MarketShut(wrapper, feedAge)` |
| 2 | open | no update for `STALE_WHEN_OPEN` (60 min) | `FeedBehindMarket(wrapper, feedAge)` |
| 3 | corporate-action blackout (15 min after the token's share multiplier changes) | any | `CorporateActionBlackout(wrapper)` |

Rules 1 and 2 need two independent sources to agree. A brief "shut" from MarketClock while the feed is still
moving changes nothing: that covers the issuer's 5-minute cut before each session ends and a one-round attestor
blip. Rule 2 covers the gap at a reopen, after MarketClock sees the issuer open but before the feed's first
post-weekend update. Rule 3 is the pause xStocks asks integrators to observe around a corporate action.

## What changes in a Morpho market

Morpho Blue reads `price()` in three places only: `borrow`, `withdrawCollateral` and `liquidate` (and anything
built on them, such as pre-liquidation). While the oracle refuses, those three revert. Nothing else reads it, so
these carry on as usual:

- `supply` and `withdraw`: lenders can always add and take out USDC, liquidity permitting.
- `repay` and `supplyCollateral`: borrowers can always reduce risk.
- Interest accrual, and every Vault V2, adapter and Public Allocator flow.

The fork test (`test/fork/MarketHoursOracleFork.t.sol`) runs exactly this on X Layer. It creates a market with the
live wNVDAx market's tokens, IRM, LLTV and oracle, wrapped in this one. Then it checks the following, against
the live Morpho contract:

- a borrow at open;
- a refused borrow and collateral withdrawal over a weekend, while repay, add-collateral and lender withdraw still work;
- a refused borrow at the reopen until the feed's first update;
- an issuer cut with a live feed that changes nothing;
- the fallbacks;
- a liquidation that waits for the reopen.

## Worst case is today's oracle

In every failure the contract falls back to `BASE`'s answer, unchanged. It never falls back to refusing:

- **MarketClock not watching.** Its last attestation for the token is over 30 minutes old (the attestor is down
  or out of gas), or the token was never attested. This is the opposite of MarketClock's own fail-closed default,
  on purpose: a lending market must not lose liquidations because Curb stopped writing.
- **A refusal has a hard ceiling.** Once the feed has been still for more than `MAX_PAUSE` (120 h), the oracle
  prices whatever MarketClock says. A wrong or compromised attestor cannot freeze a market for longer than that.
  The longest scheduled US closure is a three-day holiday weekend, about 72–84 h of frozen feed.
- **`GUARDIAN` switches the guard off.** The switch is one-way and can only restore `BASE`'s behaviour.
  `address(0)` makes the contract fully immutable.

## Trade-offs

- **Liquidations wait for the reopen too.** Morpho has one `price()` for both borrows and liquidations, so an
  oracle cannot refuse one and allow the other. While the feed is frozen, a position can only become liquidatable
  through accrued interest. The price-driven liquidations come at the reopen, when the feed moves, which is the
  same as today.
- **Borrowers cannot withdraw collateral over the weekend**, even with room to spare. They can still repay and add.
- **Apps that read `price()` get a revert during a closure.** `basePrice()` returns `BASE`'s answer for display,
  and `check()` returns `(verdict, feedAge, regime)` without reverting.
- **Gas:** about 13,500 more than the live oracle per `price()` read (20,595 against 7,116 in the fork test).
- **A Morpho market's oracle is fixed when the market is created.** Using this means a new market with the same
  tokens, IRM and LLTV and this oracle, which a curator can then allocate to.

## Reading it live

`check()` is free to call:

```sh
cast call <oracle> "check()(uint8,uint256,uint8)" --rpc-url https://rpc.xlayer.tech
```

The first value is a `Verdict`:

| Value | Verdict | Meaning |
|---|---|---|
| 0 | PRICED | MarketClock is watching and nothing is stale |
| 1 | PRICED_CLOCK_NOT_WATCHING | priced unguarded: MarketClock is not watching |
| 2 | PRICED_PAUSE_EXPIRED | priced unguarded: the feed has been still for more than `MAX_PAUSE` |
| 3 | PRICED_GUARD_OFF | priced unguarded: the guardian switched the guard off |
| 4 | REFUSED_MARKET_SHUT | rule 1 |
| 5 | REFUSED_FEED_BEHIND_MARKET | rule 2 |
| 6 | REFUSED_BLACKOUT | rule 3 |

The second value is the feed's age in seconds. The third is MarketClock's regime (0 UNKNOWN, 1 CLOSED,
2 OVERNIGHT, 3 EXTENDED, 4 MARKET).

## Deployed on X Layer, 13 Dec 2026

The eight oracles below were deployed at blocks 78,419,364–78,419,370 and verified on Sourcify (exact match). Each
was deployed by `0x78a5955b433988198bccA2E8bdC671444798f809` (MarketClock's admin), which is also its `GUARDIAN`.
Windows: `STALE_WHEN_SHUT` 900 s, `STALE_WHEN_OPEN` 3,600 s, `MAX_PAUSE` 432,000 s. No Morpho market uses them yet.

## Deploying

`script/DeployMarketHoursOracle.s.sol` deploys one oracle for each of the eight markets. Before signing, it
checks every pinned address against Morpho's `idToMarketParams`, the oracle's `BASE_FEED_1` and MarketClock's
registry. After deploying, it reads each oracle back. Deploying changes no live market, because nothing points at
these oracles until someone creates a market with one.

| Market | MarketHoursOracle | Morpho market id | Live oracle (`BASE`) | Feed |
|---|---|---|---|---|
| wSPYx | [`0x4732D11Fee4FdD706dEac3Ef45Ba59f7F48B3545`](https://www.oklink.com/xlayer/address/0x4732D11Fee4FdD706dEac3Ef45Ba59f7F48B3545) | `0xdfd1a7454eb7ae5dbbd4399f35e0207255ab479b3ceaf42cd6ec5cf2cbb8ddcc` | `0xB03Fa908cd4BaD0fa962929cdc53716Eff94b810` | `0xFf1Ad069D1500970e5f0e5375b011C24EA819950` |
| wQQQx | [`0x06E8d050b296cAF65044F68950DFEF45B0ac4A9a`](https://www.oklink.com/xlayer/address/0x06E8d050b296cAF65044F68950DFEF45B0ac4A9a) | `0x0c852bb690ec939c27ca6771de584d47e97b47a4a988526a739821fc529da9c2` | `0x110e7de022cb034d017806AA97d9B69B2023A61c` | `0x70149e006a03dF3739B8C37E4d80145Dea4c09F6` |
| wNVDAx | [`0x99D1b2e1c7A469B28eEa25D3AA73A00AA7146EBe`](https://www.oklink.com/xlayer/address/0x99D1b2e1c7A469B28eEa25D3AA73A00AA7146EBe) | `0x0c19a193032b01e2ecee6a0a35e9be9a905a78c52f24a56c6a2f64bd2e0b5601` | `0x787f5aCC336AFB68f72F125a5E20B0f0849E27dd` | `0x761FE3B4C1043862bB0c53F5fAAe19F159F6b303` |
| wCRCLx | [`0x35013A05ea2a977D50fE2659df9F9F0044EB228D`](https://www.oklink.com/xlayer/address/0x35013A05ea2a977D50fE2659df9F9F0044EB228D) | `0x22cc0f265a4a093b5c128dce91f5e339f4492740fde9ba8883998a6307b729ac` | `0xd458331982c8B9396375da9181b2CA11461B1450` | `0xbC0E9C5C5F51f93948e6A13d2bAD887BedD5d6Fa` |
| wGOOGLx | [`0x9Af44fd97edC7D0c2BD311917c31813F4fca49b2`](https://www.oklink.com/xlayer/address/0x9Af44fd97edC7D0c2BD311917c31813F4fca49b2) | `0xeb1d5993406983798777f691ad975422e9ada82f85cc13a1c3d6584416933b5d` | `0x40d4877fEDdc2bbAD31B1F5c33E724e33C5bc41B` | `0x64B67C4C176E78064E0470a062C83c17AE0FA779` |
| wSPCXx | [`0x2e23bb99dE42c07B924E22FdD4E104902D487533`](https://www.oklink.com/xlayer/address/0x2e23bb99dE42c07B924E22FdD4E104902D487533) | `0x97ea32e1a52fc99d2a6beb5659ffccb38f5cfc14286de3ca90f09cdfb3814ccf` | `0xdcBE41153A5105C6e5da97907cCc6fdb6EEEA7e1` | `0x54494E6Fb9eF83C18df10326cDb5b046E3D54Bd0` |
| wAAPLx | [`0x3Aa375F46C9363921FD1fB6Fa95Ce35D610A1896`](https://www.oklink.com/xlayer/address/0x3Aa375F46C9363921FD1fB6Fa95Ce35D610A1896) | `0xcb1b79c79585050c0bec1b084f755d27dbe70dc7015a6f9b41191519f8026c61` | `0x585Af97E05c0403a21B35664aE56Faa006F96A1C` | `0x363875dAB2910D1d7677a944EFE1BF5Be0c37E13` |
| wTSLAx | [`0xa00219dC4dd8D7EC919ea61de3EE6eDa180B0e55`](https://www.oklink.com/xlayer/address/0xa00219dC4dd8D7EC919ea61de3EE6eDa180B0e55) | `0x4c9f59cd117fa58cc1e708deee2dd9ef08bdb537f870b1e61e5cfa2419a11445` | `0x6290DD1F38FEbAc7B85b9E317086E907303587c3` | `0xf35fE36ad2A24e8197A048135b3d1787b5665AB9` |

## Open questions for curators

- Are 15 min (shut), 60 min (open) and 120 h the right windows? The replay above suggests 4 hours for open.
- Should liquidations wait during a closure, given that the feed is frozen anyway? Or would you rather keep the
  guard to the reopen (rule 2) and corporate actions (rule 3) only? Rule 1 can't be switched off on its own today;
  that would be a small change.
- Who should hold the off switch: the curator, nobody, or Curb?

## Tests

```sh
forge test --match-path test/MarketHoursOracle.t.sol             # every rule and fallback, plus a fuzz test that price() and check() never disagree
forge test --match-path test/fork/MarketHoursOracleFork.t.sol    # against Morpho, Chainlink and MarketClock on X Layer
```
