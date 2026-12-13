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

<!-- REPLAY -->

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

- Are 15 min (shut), 60 min (open) and 120 h the right windows?
- Should liquidations wait during a closure, given that the feed is frozen anyway? Or would you rather keep the
  guard to the reopen (rule 2) and corporate actions (rule 3) only? Rule 1 can't be switched off on its own today;
  that would be a small change.
- Who should hold the off switch: the curator, nobody, or Curb?

## Tests

```sh
forge test --match-path test/MarketHoursOracle.t.sol             # every rule and fallback, plus a fuzz test that price() and check() never disagree
forge test --match-path test/fork/MarketHoursOracleFork.t.sol    # against Morpho, Chainlink and MarketClock on X Layer
```
