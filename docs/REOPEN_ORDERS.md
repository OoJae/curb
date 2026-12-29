# ReopenOrders: a buy order that waits for the market to open

`src/ReopenOrders.sol`, `services/filler`, and the site's `/order` page. MIT.

**Status, 29 Dec 2026: built and tested, not deployed.** Buyers would approve this contract to spend their dollars, so
it does not go to mainnet before an outside security review. The site leaves `/order` out of its build while
`REOPEN_ORDERS` in `web/src/data/addresses.ts` is null.

## What it does

A stock token keeps trading while the stock's market is shut, with nothing holding it to the stock. An order here says
"buy $500 of this, once its market is open and the token costs no more than 0.25% above the market price". It fills
only when all of these hold, in one transaction, or nothing moves:

| Rule | Where the answer comes from |
|---|---|
| The market is open, no halt, no corporate action, and the next bell has not rung | MarketClock |
| The price moved within the last hour | the token's Chainlink feed |
| The pool's price has not jumped in the last two minutes (four 30-second averages, 10 ticks) | the pool's own history |
| The buyer's swap did not move the pool more than about 0.3% | the pool, read again after the swap |
| What arrived cost at most the buyer's limit over the feed, pool fee and price impact included | the buyer's token balance |

The money stays in the buyer's wallet until the fill, which moves it straight to the pool. The contract holds nothing
and has no owner, fee, pause or upgrade. Anyone may call `fill`; Curb's filler does so when a simulated fill succeeds.

Largest order $1,000. Limits from 0 to 1%. Five markets: wNVDAx, wTSLAx, wSPCXx, wSPYx, wQQQx, on Uniswap v3.

## What the first review found, and what changed

An adversarial review by a separate AI agent on 29 Dec 2026 found no way to take money, block a cancel or pay past the
limit by more than one wei. It did find ways to make a buyer pay almost the whole limit. This is not an outside audit.

| Found | Now |
|---|---|
| One second at an extreme price moved a two-minute average enough to pass the check | four 30-second averages, each checked |
| A push held for 91 seconds passed | refused until about 117 seconds |
| A liquidity provider could offer the stock only at the limit, inside the filling transaction | refused: the pool is read again after the swap |
| An order for the regular session could fill after the closing bell if MarketClock was late | refused from the bell MarketClock itself named |
| A made-up pool could vouch for itself through a made-up factory at deployment | the factory is a deployment parameter |
| Rounding let a fill go one wei past the limit | rounded against the fill |
| Limits up to 5% were allowed | 1% at most, 0.25% on the page |

## Known limits

- **The limit is the price to expect.** Someone who holds the pool's price up for longer than two minutes can still
  charge buyers most of what they allowed. In the test pool, ten $1,000 orders at a 1% limit paid $98.62 over the
  feed and the attacker made $41.98; two orders at 0.25% paid $4.22 and the attacker made $0.12.
- An allowance set to zero pauses orders. A later approval brings back those not cancelled or past their deadline.
- MarketClock learns of a corporate action at the attestor's next write, not the instant it is applied.
- A feed price from just before a short halt counts for up to an hour.
- USDG and USDC are counted as one dollar.
- If nobody calls `fill`, the order waits.

## Tests

```bash
forge test --match-path 'test/ReopenOrders*.t.sol'                  # 38: the rules, and every attack from the review
forge test --match-path test/fork/ReopenOrdersFork.t.sol -vv        # 4, on the five live pools; slow on the public RPC
npm test --prefix services/filler
```

On a copy of X Layer at block 79,775,789, with the site, the contract and the filler running together and the clock
moved to 1 January: an order placed while the market was shut waited, kept waiting after the open while the feed was
old, and was filled by the filler once the feed updated. In the five live pools a $1,000 fill cost 0.05% to 0.09% over
the pool's price, for 400,000 to 490,000 gas.
