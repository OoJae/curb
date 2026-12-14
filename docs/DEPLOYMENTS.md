# Deployments

## X Layer mainnet (chain 196) — 13 Sept 2026

| contract | address | source |
|---|---|---|
| **MarketClock** | [`0x160Dc415902971a7a9B5ade7f43005b36FE5B09b`](https://www.oklink.com/xlayer/address/0x160Dc415902971a7a9B5ade7f43005b36FE5B09b) | Sourcify `exact_match` |
| **Scorecard** *(superseded)* | [`0x0527930187a879B3D8704a92734641679567EddD`](https://www.oklink.com/xlayer/address/0x0527930187a879B3D8704a92734641679567EddD) | Sourcify `exact_match` |
| **Scorecard v2** | [`0x3b4076c364AbDaE93e6419CeAdEEe8CB283BEf1f`](https://www.oklink.com/xlayer/address/0x3b4076c364AbDaE93e6419CeAdEEe8CB283BEf1f) | Sourcify `exact_match` — see below |

Deployer / admin `0x78a5955b433988198bccA2E8bdC671444798f809` · attestor `0x4c3eD38809FA6469871F4e0cbEa7ae7dBdA87fb8` ·
keeper `0x4b150c0e37c9BFdb8B1FE4608A5465aE6B9a8669` — **retired 21 Sep**, never sent a transaction, drained to
the live keeper `0xd3D9Bf9Ff2A80Aa13D9C0299fadc9775343a1AF6`; see `docs/WALLETS.md`.
Total cost **0.0000578 OKB**. All 9 transactions `status=1`.

### Verified post-deploy state (read back from chain, not from the script)

- `MarketClock.admin()` = deployer; `isAttestor(attestor)` = true; `isAttestor(deployer)` = false.
- `MarketClock.registeredCount()` = 6, and every registered raw token equals that wrapper's own onchain `asset()`.
- `MarketClock.regime(wTCENTx)` = 0 (`UNKNOWN`) — correct: it fails closed until the first attestation.
- `MarketClock.rawToShares(wAAPLx, 1e18)` = `1003269012539818700`, equal to `AAPLx.multiplier()`.
- `Scorecard.clock()` = MarketClock; `Scorecard.isKeeper(keeper)` = true; `Scorecard.admin()` = deployer.
- Both contracts have a two-step `transferAdmin` / `acceptAdmin` handover.

### Registered cohort

| wrapper | raw | venue | hours mode |
|---|---|---|---|
| wTCENTx `0x41333Df9…9f9E` | `0xfa15e42C…Fe42` | XHKG | Regular |
| wSHEINx `0xff637d2d…b727` | `0x4d0ba049…3Bd6` | XHKG | Regular |
| wXIAOx `0x076CF393…82AE` | `0xfb4f81f5…DFc0` | XHKG | Regular |
| wMEITx `0xad1b65C8…fA97` | `0x0024Af2C…5f86` | XHKG | Regular |
| wNVDAx `0xa8ddb5Cd…50D5` | `0xc845b289…849d` | XNAS | TwentyFourFive |
| wAAPLx `0x943BF64D…De8f` | `0x9d275685…890a` | XNAS | TwentyFourFive |

### Transactions

| block | action | tx |
|---|---|---|
| 70,545,887 | deploy MarketClock | [`0xf07b183b…`](https://www.oklink.com/xlayer/tx/0xf07b183bb2ea147687cf6eac2058f4c48e0825b16963c822bdbd67f5135f4524) |
| 70,545,892 | deploy Scorecard | [`0xb9e217be…`](https://www.oklink.com/xlayer/tx/0xb9e217be351010fc4955d21a91431ddcbf7515b444800f69509bd8f8bc18e1a9) |
| 70,545,896 | setKeeper | [`0xd40bd220…`](https://www.oklink.com/xlayer/tx/0xd40bd220fe284fbeb42a1796eb372f617bba2c831b4a8b7d5b926154628b63c0) |
| 70,545,901 | registerAsset(0x41333Df9…) | [`0x2f608076…`](https://www.oklink.com/xlayer/tx/0x2f608076716e12f9f1618502cedcd69e6364813c4906126eae34c6103fc2eb86) |
| 70,545,905 | registerAsset(0xff637d2d…) | [`0x98419c2e…`](https://www.oklink.com/xlayer/tx/0x98419c2edf1dba4c22c4bb9b58bdb2120c56e0ef853c7b744e9145cc98ce2eeb) |
| 70,545,909 | registerAsset(0x076CF393…) | [`0xd04d6834…`](https://www.oklink.com/xlayer/tx/0xd04d6834c14c308f7408f62bfce3fafe3f4765419c63adf7ad9ae5d1d2aaac3a) |
| 70,545,914 | registerAsset(0xad1b65C8…) | [`0x4b5eaed2…`](https://www.oklink.com/xlayer/tx/0x4b5eaed2d816a44bbefd1bdb9d19e9e261b8313343dbd6660855c7b000f283d2) |
| 70,545,919 | registerAsset(0xa8ddb5Cd…) | [`0x61822596…`](https://www.oklink.com/xlayer/tx/0x618225963d13c3cccd7859dc16cb481cb4ca5e915ba21c090bbdd912ad9e2cf4) |
| 70,545,923 | registerAsset(0x943BF64D…) | [`0x149969af…`](https://www.oklink.com/xlayer/tx/0x149969afcb1bd0e60d83d1c3f0b669c2b287d0d021361d947567d58d2a9c4fda) |

Reproduce: `forge script script/Deploy.s.sol --rpc-url xlayer --account curb-deployer --sender <deployer>`
(without `--broadcast` to simulate). Raw broadcast log: `broadcast/Deploy.s.sol/196/run-latest.json`.

---

## Scorecard v2 — 21 Sept 2026

**`0x3b4076c364AbDaE93e6419CeAdEEe8CB283BEf1f`**, Sourcify `exact_match` (creation and runtime).
Deployed in one script: constructor, `setKeeper`, and five `setPriceSource` calls. 3,727,316 gas,
**0.000149 OKB (~$0.017)**.

The v1 address above is **kept, not deleted**. It never recorded a row, and the reason it was
replaced is part of the record:

> `settle(bytes32 id, uint128 reopenPrint, uint8 source)` was `external` with no keeper gate and no
> validation of the price. Settlement is permissionless *by design* — the record must keep accruing
> if Curb's keeper dies — but v1 let any passer-by grade every row against an invented number, with
> no revision path to undo it. Found by reading the deployed contract before writing a producer for
> it, while zero rows existed.

**v2 `settle(bytes32 id)` takes no price at all.** Nobody, Curb included, supplies the number the
mark is graded against; the contract reads the wrapper's registered pool itself.

### Price sources — pinned, write-once, validated on registration

`setPriceSource` is admin-only and **write-once per wrapper**: an admin who could re-point the oracle
after seeing a mark could choose their own grade.

| wrapper | pool | pair | side | cardinality | `priceNow()` at deploy |
|---|---|---|---|---|---|
| wTCENTx | `0xC89d8b547ceA7CdeAa7474E7a90B6baD01fE992f` | /USDG f500 | token0 | 32 | 54.597441 |
| wXIAOx | `0xdc7f2F41B48cD4F482D8C900Ac2fA1B5aD058417` | /**USDC** f500 | token0 | 32 | 3.504446 |
| wMEITx | `0x54E89e9acaFb073e7fd8471312E753A661b470C7` | /USDG f500 | token1 | 32 | 9.328504 |
| wNVDAx | `0x2a2B11730C2b6d99a58034A869dd810D7300a7b2` | /USDG f500 | token1 | 256 | 223.772851 |
| wAAPLx | `0xc44bd9c8589026D28D1632d7b86b2Efb6cDc8fd2` | /USDG f500 | token1 | 256 | 338.063874 |
| **wSHEINx** | *none* | — | — | **1** | reverts `NoPriceSource` |

Pools are **pinned constants, not discovered at runtime**. A full sweep of 6 wrappers × 3 stables ×
4 fee tiers on 21 Sep found 17 pools: 11 hold zero liquidity, one (`wAAPLx/USDC`) was never
initialised, and `wMEITx/USDG` at the 1% tier quotes **6.1% away** from the real book on a stale
print with no trades in 11 hours. `getPool()` would have picked it.

### Three measured findings that changed the contract before it was deployed

1. **`observe()` on a cardinality-1 pool returns spot, successfully.** With one stored observation
   the pool extrapolates it forward at the *current* tick, so the "average" is arithmetically equal
   to spot with zero smoothing — and `observe()` does not fail to tell you. Verified live: every
   cardinality-1 pool returned a tick deviation of exactly **+0** at both 300s and 1800s. A guard
   comparing spot to that TWAP compares spot with itself, forever. v2 therefore requires
   `observationCardinality >= MIN_OBSERVATION_CARDINALITY (32)` at registration, which is why
   **wSHEINx has no price source**: its only live pool is cardinality 1. It gets one when that pool's
   cardinality is raised and has filled — not before.
2. **The guard window must close before settlement opens.** v2 originally averaged the 5 minutes
   *ending at* settlement, which reached back across the reopen itself. A genuine overnight gap would
   then read as manipulation and revert — so the closures with the biggest gaps, the ones the whole
   record exists to show, would have been the only ones that could never be settled. `setPriceSource`
   now enforces `twapWindow < SETTLE_DELAY`; registered at **120s**, so at `settleAfter + 300` the
   averaged window covers reopen+180 … reopen+300, wholly after the market came back.
3. **A cardinality-1 pool's `observe()` also reverts `OLD` non-deterministically** — its lookback is
   only as long as the time since the last trade. Demonstrated live on the wSHEINx pool inside 12
   minutes: `observe([0,1800])` succeeded at 13:48Z (last write 7,329s earlier) and reverted at
   14:02Z (last write 600s earlier). A settlement depending on it would fail precisely when someone
   was trading against it.

Counter-intuitively the quiet Hong Kong pools are the **better**-provisioned oracles: 32 slots on a
thin book retain 6–47 hours of history, while 256 slots on wNVDAx/wAAPLx retain under 2 hours because
they trade every ~25 seconds.

### Verified post-deploy state (read back from chain)

- `admin()` = deployer, `clock()` = MarketClock, `isKeeper(0xd3D9…1AF6)` = true.
- `SETTLE_DELAY()` = 300, `SETTLE_WINDOW()` = 6h, `MIN_OBSERVATION_CARDINALITY()` = 32.
- Five `priceNow()` values as tabled above; `priceNow(wSHEINx)` reverts `NoPriceSource`.
- Every pinned pool independently re-checked for token side, non-zero liquidity and cardinality
  before the script ran.

## The archive — `archive.curb.markets`, 22 Sept 2026

Domain `curb.markets` registered at Cloudflare Registrar (registry Identity Digital); RDAP returned
404 on 21 Sept and 200 on 22 Sept. Zone delegated to `ezra`/`penny.ns.cloudflare.com`.

R2 bucket **`curb-archive`**, Asia-Pacific, Standard class (the free tier covers Standard only).
S3 endpoint `https://e38cb9baf5a71676deda49343e9d53d3.r2.cloudflarestorage.com/curb-archive`.
The account id in that hostname is not a secret; it appears in every dashboard URL.

| setting | value | verified from outside |
|---|---|---|
| custom domain | `archive.curb.markets`, Active | `curl -I` → **404 from the bucket** (not NXDOMAIN, not 522), `cf-ray …-SIN` |
| public r2.dev URL | **disabled** | — |
| bucket lock `lock-rounds` | prefix `rounds/`, **indefinite** | read back from a fresh page load |
| bucket lock `lock-marks` | prefix `marks/`, **indefinite** | read back from a fresh page load |
| bucket lock `lock-witness` | prefix `witness/` (covers `witness/tx/`), **indefinite** | read back from a fresh page load |
| `index/` | deliberately **unlocked** — rebuildable convenience, rewritten | — |
| CORS | `*` may `GET`/`HEAD`; max-age 86400 | preflight `GET` → 204 with `allow-origin: *`; preflight `PUT` → **403** |

**What the lock does and does not protect against.** A lock rule blocks both deletion *and*
overwriting of any object under its prefix. The rule itself can be removed by the account owner, so
this is not protection against the owner; it is protection against a leaked **object-level** API
token, which has no permission to change bucket configuration. That is the threat model: a
compromised host must not be able to rewrite the record.

**Cache headers are set per object, not by a zone rule.** Evidence objects are immutable and get
`public, max-age=31536000, immutable`; the index is rewritten and must not. A zone-wide cache rule
on the hostname would make the index immutable too, so the publisher sets `Cache-Control` on each PUT.

### Publisher live — 24 Sept 2026 20:32Z

Three **Account API tokens**, one per writer, each **Object Read & Write on `curb-archive` only** (no bucket
configuration, so none can lift a lock): `curb-archive-a` (host A), `curb-archive-b` (host B),
`curb-archive-keeper`. Created in the dashboard and written straight to where they are used: Railway variables on
`attestor-a` (kept by `preserve()` in `.railway/railway.ts`), and root-owned `0600` files
`/etc/curb/attestor-b.r2.env` and `/etc/curb/keeper.r2.env` on the VPS. The Mac keeps a `0600` copy in
`~/.foundry/curb-secrets/` for the backfill. No value was printed or committed.

| writer | deployed | `/healthz` `archive` after the deploy |
|---|---|---|
| host A (`railway up services/attestor`, deployment `016bc550`) | 20:28Z | `enabled: true`, first object `rounds/0x0d42afa2…5374.json` published in the first minute, `failed: 0` |
| host B (`script/hostb/deploy.sh`) | 20:33Z | `enabled: true`, `armed: true`, standby |
| keeper (same script, `KEEPER_MODE=live`) | 20:33Z | `enabled: true`, `mode: live` |

`https://archive.curb.markets/rounds/0x0d42afa253ba138690564fa19f3ab0dc6a6d2f0e9d80b7df2af8849581da5374.json`
→ **200**. Everything written before 20:32Z is filled by `tools/archive/backfill.ts`, which checks each object
against the chain (`curb-verify tx`'s own pipeline) before it uploads it; log in `artifacts/archive/`.

**A superseded token.** A first token, `curb-archive-host-a`, was created on 24 Sep ~14:00Z. Its value was
exposed in an automation log while the dashboard was being read, so it was never used; it had the same
object-only scope on this one bucket. **Deleted by the user in the dashboard, 24 Sep ~22:30Z** (the dashboard
refuses deletes from automation).

## X Layer Builder Code — `dd7u50nckt5e729f`, 24 Sept 2026

Minted from the OKX developer portal by `0xacaf…e490`: tx
[`0xc3315eb4…051b`](https://www.oklink.com/xlayer/tx/0xc3315eb4785c394567ee74e86ee6210443bb0ea80fac8564d15a4598482f051b),
block 71,444,945, status 1, 110,651 gas. Registry (ERC-721 "Builder Codes" / `BUILDERCODE`):
mainnet `0xd6c426f9c077358735622ae5a83468dc0510823b`; testnet `0x33907e98d7392d95212b05ab03f091e02d7815bf`.

ERC-8021 **schema 0**, per OKX's own integration guide (no registry address or chain id embedded).
The suffix is a 34-byte constant, derived with OKX's `ox@1.7.5` `Attribution.toDataSuffix` and
checked byte-for-byte against the hand formula `utf8(code) ‖ 0x10 ‖ 0x00 ‖ 0x8021×8`:

```
0x6464377535306e636b74356537323966100080218021802180218021802180218021
```

It round-trips through `Attribution.fromData` to `{codes: ["dd7u50nckt5e729f"], id: 0}`. **Not attached
at mint;** attached to every Curb transaction from 24 Sep 06:27Z (see "Builder Code attribution" below). It goes inside `Sender.prepare()` before the `eth_call`
simulation, after one mainnet `eth_call` confirms the target functions ignore trailing calldata.
Attribution is visible on OKLink next to each transaction hash.

## `curb-asp` — the paid API at `https://api.curb.markets`, 24 Sept 2026

Railway service `curb-asp` (region `sin`, volume `asp-data` at `/data`), deployed by upload from
`services/asp` with its own Dockerfile. Custom domain attached with `railway domain` (Railway's config
file cannot register one) behind a **DNS-only** Cloudflare CNAME `api → i9sejppz.up.railway.app`, plus
the TXT ownership record `_railway-verify.api`. Never proxied: a proxy may cache or rewrite a 402.

Payments settle through OKX's own Broker with the team's Onchain OS API key; the three credentials were
piped into Railway from `~/.foundry/curb-secrets/okx-api.env` and never typed into a command. Receives
to the receive-only `curb-revenue` wallet `0x277cA91276A3801667B76C97Da3872Ccb6E96068`.

Verified live from outside, 24 Sept 07:1xZ:

| check | result |
|---|---|
| `/healthz` | `ok: true`, **`payments.ready: true`** (Broker handshake with the real key succeeded), cohort 6, Scorecard 15 rows, RegimeChanged index caught up (278 transitions since block 70,617,365) |
| unpaid `GET /v1/closure-calendar` | **402**, x402 v2, `exact`, `eip155:196`, USDT0, `amount 10000` ($0.01), `payTo` curb-revenue, with a truthful preview (wTCENTx open; next closure 07:55Z → 01:30Z, 17.6 h) |
| unpaid `/v1/accuracy-record`, `/v1/discount-curve` | **402**, `50000` ($0.05) and `100000` ($0.10) |
| `/`, `/v1/assets`, `/.well-known/x402` | 200 |

### Listed on the OKX AI marketplace — agent #13869, 24 Sept 2026

Registered with `onchainos` 4.6.2 from the team's Agentic Wallet `0x055b…7105` (see `docs/WALLETS.md`)
in [`0xe2420407…ccc7`](https://www.oklink.com/xlayer/tx/0xe2420407a65b51a468f060a52496e15587ce13d1c23fccff30330d8ab293ccc7),
then submitted for listing review (`submitApproval.success: true`), and **listed on 25 Sept 2026** (`get-my-agents`: status active, "Listed — eligible for task recommendations"; public page https://www.okx.ai/agents/13869). The exact text
submitted is `script/asp/agent-description.txt` and `script/asp/services.json`; the avatar is
`script/asp/curb-avatar.png`. Three A2MCP services: Closure Calendar ($0.01), Reopen Price Accuracy
Record ($0.05), Closure Discount by Duration ($0.10). No subscription and no free trial: A2MCP
forbids both.

Before submitting, four independent reviewers checked each claim in the text against the live endpoints
and the code. They found one blocker in the service and two claims the data did not support:

- **OKX's endpoint self-check is `curl -i -X POST <endpoint>` with no parameters, and expects 402.** The
  API answered 405 to any POST, and 400 to a bare calendar GET (`missing-symbol`). Fixed and redeployed:
  a priced route now answers POST exactly as GET, with parameters from the query string, a flat JSON body
  or a form body (the same name in two places with different values is a free 400); the calendar's
  `symbol` defaults to wTCENTx; an empty `horizonDays=` means the default, as on the other routes.
  Verified live: a bare POST to all three priced paths returns 402 with the challenge, and
  `onchainos payment quote` on each bare URL decodes it as supported, paying curb-revenue.
- **"Closing VWAP" was the last pool price in all 15 settled rows**: nothing traded in the 15 minutes
  before any cut, so the keeper committed the last print as the baseline, and the chain cannot tell the
  two apart. The listing and the route's own description now say "the pre-close price (the 15-minute
  closing VWAP, or the last pool price when nothing traded)". **Correction (16 Nov 2026, D-15):** the reason
  given is wrong. The pools printed 1, 2, 50, 27 and 118 swaps in the 15 minutes before the five cuts behind
  those rows (7 of the 15 row windows held at least one). The keeper committed the last print because it
  decoded no Swap logs, not because the window was empty, and so the baseline is the last print in every row
  before block 76,038,603, not only these 15.
- **"A mark before every reopen" overstated coverage**: wSHEINx has no price source and closures shorter
  than 30 minutes are skipped. The agent description now says "the closures it has graded".

### The first paid call — end to end through OKX's own buyer CLI, 24 Sept 2026 11:56Z

A **team** wallet paying the team, disclosed as such (`docs/WALLETS.md`): it proves the rail, not demand.

1. The team withdrew 0.01 OKB from its OKX exchange account to the Agentic Wallet `0x055b…7105`, which
   swapped 0.009 OKB → 1.061866 USDT0 through OKX's DEX aggregator (Uniswap V3, 0.04% impact) in
   [`0x60d93474…8283`](https://www.oklink.com/xlayer/tx/0x60d93474f738158a87bfff9c2018dfcd7065f9b6c70c270b0e0a7bc8145e8283),
   block 71,481,865. The wallet paid no gas for it.
2. `onchainos payment quote` on `/v1/closure-calendar?symbol=wTCENTx&horizonDays=7` → `payment pay`: the
   Agentic Wallet signed an EIP-3009 authorization in OKX's TEE, the CLI replayed the request, and the
   API answered **200** with the paid calendar (9 windows) after the OKX Broker settled.
3. Settlement [`0xe8740458…4de7`](https://www.oklink.com/xlayer/tx/0xe8740458e49025873da915705e05c8a1156882813e81411caea1d2f8ce1b4de7),
   block 71,481,945, status 1: **10000 USD₮0 units ($0.01) from `0x055b…7105` to curb-revenue
   `0x277c…6068`**, submitted by OKX's relayer `0xde95…0591`, with the token's `AuthorizationUsed` event.
4. Receipt [`/receipts/0xcee1ee75…817c.json`](https://api.curb.markets/receipts/0xcee1ee75f7323746b96afa5f4056640507a96d02316ba40f9010ac2d58a9817c.json),
   served immutable. Its id is `keccak256(transaction ‖ responseDigest)`, and `responseDigest` is the
   sha256 of the exact 2,256 bytes delivered. Checked independently: the answer the buyer received,
   serialised in the server's key order, hashes to that digest.

**A finding about OKX's CLI, for anyone checking a receipt:** `onchainos payment pay` prints the paid
answer re-serialised with its keys sorted, so its output is not the bytes the server sent, and hashing it
does not reproduce `responseDigest`. The receipt binds the exact bytes on the wire; a buyer that wants to
check it must keep the raw response body (or restore the server's key order, as above).

## W3 — ReopenPointer, ReopenNote, ClosedAuction, EligibilityRegistry — 24 Sept 2026 ~18:00Z

Deployed from `curb-deployer` with `script/DeployW3.s.sol` (`DESK`/`AGENTIC` = the two disclosed team
wallets). Every contract is verified **Sourcify `exact_match`** (solc 0.8.28, prague, 200 runs). None of the
four has an upgrade path; only the registry has an admin (the deployer), and it can only allowlist
addresses.

| contract | address | tx | block |
|---|---|---|---|
| EligibilityRegistry | `0xd7251b562eD07374ccD2436a7EfC0bA3A28ce938` | `0xbcfa3232843a3f9ab72527027b32ebea8269028f1aaf0fff5db6e89746ae2918` | 71,503,708 |
| setEligible(curb-desk) | — | `0xac68b06045aeee1856adabbace31b08e6aaa4dc2c52274ed29cbed0b9a2bb65f` | 71,503,711 |
| setEligible(Agentic Wallet) | — | `0xc87a92c1b8dc84daa7d82a3a3a47090e76f2db6a96b2d16d424bd6807e370370` | 71,503,714 |
| ReopenPointer | `0x85AB0FebdFa7201E65eA01bd3e4CC6F9c0Ac4471` | `0x5932cfa10a7cf35ffac945c1585367a9ed74f88e8a7055c11675b09cade5ac57` | 71,503,717 |
| ReopenNote (CURB-RN) | `0x7B2AcB0Db3316f7B8cf1B287796a2273871F011B` | `0xf7b5a5c2b009605692cc9a71b51260302b6e865da56db18e144a7616a71ea567` | 71,503,720 |
| ClosedAuction | `0xAc74864d69DdB940ADfDB39E69751759a32bb80D` | `0x88dffc00aac47f6e099fcad1b5278793bd7968dd0109e241f07d54a4ca640af3` | 71,503,723 |
| first `observe(wTCENTx)` (shut) | — | `0x425cafd15dc74f55a77ea9032c819db54ea6ecab67e1e7709f8e0feb89837e1a` | 71,503,726 |

Note caps (immutable, from D-3): wTCENTx 175e18, wNVDAx 220e18, wAAPLx 14e18 wrapper shares per closure.

**Before deploy, two adversarial reviews** (correctness, security/griefing, economics; every finding
independently re-verified) changed the code:
- A per-closure open-interest cap, so notes that unlocked but were never redeemed can't block later closures.
- `redeem` to the note contract itself is refused.
- Lots end by MarketClock's attested next transition (`NoCutoff` / `SpansTransition`). The pointer only
  counts *witnessed* reopens, and a session nobody observed could otherwise have allowed a bid made with
  hindsight. This also keeps overnight lots clear of HKEX's 09:00 pre-open auction.

### Oracle depth for the Hong Kong pools — 24 Sept 2026

The review also found that the wTCENTx pool's TWAP ring held only 32 observations against Scorecard's
120-second window. For well under $1 of dust mints, anyone could make `priceNow` unreadable and so block a
reopen print, or a Scorecard settlement. The deployer called the permissionless
`increaseObservationCardinalityNext(256)` on all three pools (with the Builder Code suffix):

| pool | tx | block | gas |
|---|---|---|---|
| wTCENTx/USDG `0xC89d…992f` | `0xec2a0c5ae2e9601be8e83e126583fdec1b008d3aaf4cf372f27a2735edc7cc07` | 71,503,966 | 5,010,748 |
| wXIAOx `0xdc7f…8417` | `0x25ab8c7c6489e889a9482787dcb98ab8f63eebfcf8c89e6943790020193c9379` | 71,503,972 | 5,010,748 |
| wMEITx `0x54E8…70C7` | `0x210dc4c8b91a97e66dade3f1f7582844f3818bf8284c8f95849b06e704a80056` | 71,503,979 | 5,010,748 |

The ring grows to 256 as trading writes observations into it. Once it exceeds 120, the attack can't
succeed, because the pool writes at most one observation per second.

## W4 — DepthCert, CurbCredit and the maker allowlist — 24 Sept 2026 ~19:15Z

Deployed from `curb-deployer` with `script/DeployW4.s.sol` (`REGISTRY` = the W3 borrower registry). All
three are verified **Sourcify `exact_match`**.

| contract | address | tx | block |
|---|---|---|---|
| EligibilityRegistry (makers) | `0xbA1aB5027e826D564EA913b3f7acb95Fd651758E` | `0xe41c715c4710c04601a50a04c4640e4f86b05846acb6ccff0ed12aa65b8b4393` | 71,507,846 |
| setEligible(curb-desk) (maker) | — | `0x385dcc285ed63a0f5577057b5a8164cd2dc20224880cc065803abf6cdb43573e` | 71,507,852 |
| setEligible(deployer) (maker) | — | `0x3e5f88a6cdf389fe37443c28ebab011b58a7ea6d5ffb0ba4e2cc1ca0b38652f9` | 71,507,854 |
| DepthCert | `0x702b1a988765f85162F4829175EF4232197e9C6D` | `0x0b1d619895c378e2288100684c6a2359885f997b5a7f497175c44c5f0ca3fd0f` | 71,507,861 |
| CurbCredit | `0x23c778c88C3ABf0Ad750f703C5F04cB3129ee339` | `0x8ad640d0ed4a9e07d47bb532f59c153621c6714c427c1ceb382def061a868543` | 71,507,867 |

**Makers and borrowers are on separate allowlists.** A maker's bid sets every borrower's LTV, so the right to
post a bid naming CurbCredit is granted separately from the right to borrow. The maker registry holds only
curb-desk and the deployer. **Correction (25 Sept, found in review):** the two lists are separate contracts but not
disjoint. curb-desk is on both: the notes/borrower registry `0xd725…e938` since block 71,503,711 (for the cycle-2
bid it was to make) and the maker registry since block 71,507,852. So one team wallet can both borrow and set the
LTV. No position depends on it (curb-desk has never borrowed; the Agentic Wallet, the only borrower, is not a
maker), and curb-desk was removed from the borrower registry once the 25 Sept demo was over: `setEligible(curb-desk, false,
keccak256("curb-desk removed from the borrower and bidder allowlist after the 25 Sep 2026 demo: a maker must not also
borrow"))` from D at 08:17Z, tx `0xc505987a875c78e43d222bfa498b4f84d63e008b45933ee6aca205996a33b0a6` (block 71,555,260). Read back:
curb-desk borrower false, maker true; the Agentic Wallet borrower true. The two lists are now disjoint. An earlier
version of this paragraph said a borrower "must never be able to post one"; that was the intent, not the state.

**Three adversarial review rounds changed the design before deploy.** Each finding was independently
verified with a PoC, then fixed and regression-tested.

**DepthCert**
- An expired but unwithdrawn cert no longer counts toward a maker's commitments, and anyone can withdraw
  one once it has expired.
- Open books are uncapped.
- The minimum notional is 1 USDG, and no fill can leave an unfillable dust remainder.
- A maker naming a beneficiary must be on the maker allowlist.

**CurbCredit**
- Bad debt is booked only when every share has been seized. A partial liquidation reduces the debt and
  leaves the rest owed.
- LTV is per position: `min(regimeCap, minBid/P)`, scaled down when the honoured book no longer covers
  everything lent. Idle collateral can't push anyone else into breach.
- A cert counts only if it outlives the next closure plus a full 30-minute cure. The horizon depends on
  the asset's hours mode, so a 24/5 name's routine session changes don't margin-call its loans.
- Every fallback read fails closed when starved of gas, so a starved `tick` can't bank cure time.
- `borrow` and `withdraw` refuse inside a successful transaction and emit `Refusal`.

Tests on main at deploy: **301/301**, plus fork suites against live mainnet state and the invariant runs
recorded in `artifacts/w5/`.

## MarketClockStatus — a Chainlink-style status adapter over MarketClock, 25 Sept 2026 08:12Z

**`0xD5EEeD33117c7B2B39EF1Dad7e0eeEDe6b9836d9`**, Sourcify `exact_match`, deployed by D in tx
`0xe778bcc28c587aad06b0e2877084b5e1e263ebd23543eed0cd922c1f333af5e3` (block 71,554,818), `script/DeployStatus.s.sol`.
No admin, no storage beyond the immutable clock address, no funds. `marketStatus(wrapper)` answers in Chainlink
Data Streams v11 codes from MarketClock's fail-closed views (`regime()`, `primaryCapNow()`, blackout, halt); never
from `stateOf()`. Read back right after deploy (HK shut, US extended hours): wTCENTx, wXIAOx, wMEITx, wSHEINx → 5;
wNVDAx, wAAPLx → 3; `clock()` = MarketClock. It carries no Builder Code: a deployment is initcode, and the adapter has
no write function to carry one later. 330 unit tests and a 3-test mainnet fork suite passed before deploy.

## Live demo on mainnet — team wallets only, 24–25 Sept 2026

Every counterparty below is a Curb team wallet (K = curb-desk `0xe1df…9A3E`, a Foundry keystore; A = the team's
OKX Agentic Wallet `0x055b…7105`; D = the deployer). Funding and every transfer between them is in
[`WALLETS.md`](WALLETS.md). This is a demonstration of the mechanism, not usage.

**Attribution on A's transactions.** The Agentic Wallet is an ERC-4337 account: OKX's bundler sends
`handleOps` to the EntryPoint, and the Builder Code suffix sits inside A's inner call (for example byte 780 of
1,061 in the bid), not at the end of the outer transaction. An explorer that reads only the outer calldata will
not show the attribution for A's rows. K's and D's transactions end in the suffix.

### W3 cycle 1 — overnight 24→25 Sept (HK shut 08:00Z → 01:30Z)

| step | who | tx | block |
|---|---|---|---|
| approve 0.1 wTCENTx to ReopenNote | K | `0xa41ec8e3cf54901dfce11e8ebec645b268c8e3442cd6b9b8f9ef59626398c4e9` | 71,508,611 |
| mint note 1 (0.1 wTCENTx escrowed) | K | `0xcf3dfa55bc02bf0cec35422cc3561a98e7bb79bb779d13c27f51f3df277a1c40` | 71,508,619 |
| setApprovalForAll(ClosedAuction) | K | `0x56b91d1fe476aae48c7a0c755d8de6fd49be2774863d8870c87e037d30d9d072` | 71,508,670 |
| list lot 1: 5.60 → 5.43 USDG, ends 01:00Z (09:00 HKT) | K | `0xaa7f91690bbba12d9291461545dc8a5a3f7c7a169076ec4ff5e7f1212f3af660` | 71,508,704 |
| approve 5.60 USDG to ClosedAuction | A | `0xad701253198a9f9a6796a7c1d0a02d4bb692def4d37f57c9a98ce6d6ae068e44` | 71,508,743 |
| bid: lot 1 sold to A at **5.595137 USDG** (03:24:03 HKT), 35 bp under the reference | A | `0xf23e727c1a37c111e339f480caf15bf67cf2671139f355d11853ec1188cfd3d3` | 71,508,807 |

Completed at the 25 Sept 01:30Z reopen:

| step | who | tx | block |
|---|---|---|---|
| `observe`: the reopen witnessed, epoch 1 opened at 01:30:32Z (the backup witness from D landed first) | D | `0xeb01d9f84355aec74ac3e75033d68f40930033d1d234d631e1790f46b32d991c` | 71,530,796 |
| `redeem(1, 0.1e18, A)`: note 1 burned, 0.1 wTCENTx delivered to A | A | `0xd102eca8ef75190302419edf008ecbb9117a71c67e9978a4179473d9be29e383` | 71,530,833 |
| `recordPrint(wTCENTx, 1)` at openedAt + 303 s: **55.7357 USDG a share** | K | `0xce7b9189f3cf83ffbeb79f52096869aa3ded77e489f18f84d0a8674914b9fb66` | 71,531,111 |

`realisedDiscountBps(1)` = **−38**: at the reopen print the lot was worth 5.5736 USDG, and A had paid 5.5951, so the
buyer paid 38 bp more than the reopen was worth. Tencent reopened lower (HKEX open −78 bp on the previous close).
The seller, holding the stock, would have done 38 bp worse by waiting. A backup `recordPrint` from D at +310 s
reverted on chain (`0xba096762…4333`, AlreadyPrinted): poke's print had landed first, as designed.

### W3 cycle 2 — Friday lunch recess, 25 Sept (HK shut 03:55Z → 05:00Z)

| step | who | tx | block |
|---|---|---|---|
| approve 0.1 wTCENTx to ReopenNote | K | `0xb57566e6dc13c5f1580588d5c5530d1f7ebb024b116d9ad7ffa881f120614544` | 71,539,879 |
| mint note 2 (0.1 wTCENTx escrowed), 04:02Z | K | `0x646922f0331dc7a63f1a05aa06edd7a7713bc64ada8ef7ddad439279f5e9bf94` | 71,539,903 |
| list lot 2: 5.57 → 5.40 USDG over 20 min, ends at MarketClock's 05:00:00Z cutoff | K | `0x97ff93d190438978ade1cccb5cf67eb7db9f4bee0900e12ff71fe6b5329d8455` | 71,539,949 |
| approve exactly 5.57 USDG to ClosedAuction | A | `0x116f41c80dfd711105df6f7a8c0312559277ef8f8342962476a0c45df2d79dd5` | 71,540,214 |
| bid: lot 2 sold to A at **5.529059 USDG** at 04:07:54Z (12:07 HKT, mid-recess), priceNow at listing 55.7362 | A | `0x3a92efa702207705c0d8a8e041232f34b59bd39e6cb015ee1b543e878c467c31` | 71,540,238 |
| `observe`: the 05:00Z reopen witnessed, epoch 2 opened at 05:00:31Z (the backup witness from D again) | D | `0x8228690c084def9ddb4e71096ab723236ffdb15f229deb6f537937cf8b9eb03e` | 71,543,395 |
| `redeem(2, 0.1e18, A)`: note 2 burned, 0.1 wTCENTx delivered to A | A | `0x483a3a01bc3046808199be8d2fbb954574216676a2641af94e8383f979468f05` | 71,543,421 |
| `recordPrint(wTCENTx, 2)` at openedAt + 303 s: **55.7375 USDG a share** | K | `0x988f3e9b9bf913b425447b92994cdb64c104db01635d98661b3c78bd97eaaa95` | 71,543,710 |

`realisedDiscountBps(2)` = **+80**: at the reopen print the lot was worth 5.5737 USDG and A paid 5.5291, so this time
the buyer earned 80 bp for carrying the recess. With cycle 1's −38 bp, the first two graded prices for an hour of Hong
Kong closure risk point in opposite directions, which is what a price for risk should do.

Run by `script/w3/cycle2b.sh` (hardened after the pre-flight audit: ids found on chain, the listing retried through
the cutoff refresh, A's effects checked on chain), with the redeem by `script/w3/redeem2.sh`.

### W4 — before the reopen, 24 Sept ~21:30Z (HK shut)

| step | who | tx | block |
|---|---|---|---|
| maker-approve USDG to DepthCert (unlimited, a maker's allowance must cover all its live certs) | K | `0x0594a5e45ec693ae3c9c98978d34627a95c7b71f862936c6687d901d022dd306` | 71,516,056 |
| fund the reserve: 3 USDG | K | `0x5e2a8be6bcf09bc1ea8b5f1f948402a2769c8621faae632de9b074edd76a25fa` | 71,516,155 |
| approve exactly 0.05 wTCENTx to CurbCredit | A | `0xd75527290def9c5ac8878b77b54630960c70de5af2edca0c5825890154b04619` | |
| deposit 0.05 wTCENTx | A | `0xeb927854b5580c55350ebda8206cec05a5925cdcb73fdc01e548f4524df65b8b` | |
| borrow 1.4 USDG → **`Refusal(NoDepth)`, requested 1,400,000, allowed 0, in a successful transaction** (nothing moved) | A | `0x8bd873d77176dab81ad860c1496937d2e7535c8a6b91f0be5902936b408b5c7a` | 71,516,369 |

### W4 — the afternoon session, 25 Sept (HK open 05:00Z → 07:55Z)

| step | who | tx | block |
|---|---|---|---|
| `DepthCert.post`: cert 1, 0.028 wTCENTx at 52 USDG a share naming CurbCredit, bond 1 USDG, expiry Sat 17 Oct 06:00Z | K | `0x19c80f58740a4ebb37b07613023d314a5a43119e3e8c754054f6983e40ebbd43` | 71,544,327 |
| → `ltvFor(wTCENTx)` **0 → 6,000 bps (60%, the open cap) in that one transaction**; `ltvEffective` 6,000 | — | | |
| `borrow(wTCENTx, 1.4 USDG)` → `Borrowed(1,400,000, debt 1,400,000, ltv 6,000)` | A | `0x438c26de55074b10ccce9b45341203a071e21482d91d3257ccc5e291d78fd0a4` | 71,544,372 |

**The proved fade, 25 Sept ~05:30Z** (maker D, never K, so the credit line's depth is untouched: `ltvFor` stayed 6,000):

| step | who | tx | block |
|---|---|---|---|
| maker-approve USDG to DepthCert | D | `0x20f87f9d82891e146511f2239e224c27d74b48e3123f9d2cc0ae7133bd9243ab` | |
| `post` cert 2: 0.03 wTCENTx at 52 USDG a share, beneficiary A (only A may take), bond 0.2 USDG, 26 h | D | `0x70e2a3f07d824f8115ae162c8c872d86d73f45c7b46f54694630edb172aaef37` | |
| `approve(DepthCert, 0)`: the maker walks away from its bid | D | `0x1a87f9cc17201ce79185911acf9b7f9d67756622a97aff6532ab7c2190ca2117` | |
| approve exactly 0.03 wTCENTx to DepthCert | A | `0xd0d352cf54eac16175a47e2034dc68d048ea76797953b969a2cffc327a8738ce` | |
| `take(2, 0.03e18, A)` → **`Faded(id 2, taker A, maker D, shares 0.03, costOwed 1.56 USDG, bondSlashed 0.2 USDG, reason ALLOWANCE)`**: the maker's leg failed, the whole bond went to A (USDG 3.107630 → 3.307630) and A's shares came straight back (0.268390 wTCENTx before and after) | A | `0x6dd0bd29ebc5335ec8a68a4e9799c5d4c7fe5edf4dd6d954ca3d4b14aeebf470` | 71,545,313 |

The same borrow was refused with `Refusal(NoDepth)` at 21:30Z the night before (above). What changed between them is
one bonded bid.

**The 07:55Z cut, with no transaction:** at 07:56:26Z `ltvFor(wTCENTx)` read **3,000** (the shut cap, 30%), regime
CLOSED, cap 0. A's position: debt 1.400021 USDG (5% APR accrued), limit 0.835312 USDG, so it is in breach by the
contract's own views.

| step | who | tx | block |
|---|---|---|---|
| `flagBreach(A, wTCENTx)` at 07:56:43Z → cure clock active, `lastOpen = false`, `openSecondsUsed = 0`, price at breach 55.6875 | K | `0xd598c4fb42ed4883df6067968758ef30b8e955641b15f325888e605700de2e57` | 71,553,967 |

The cure clock is **frozen**: it counts only witnessed open-market time, so it stays at 0 of 1,800 seconds until Hong
Kong reopens (Mon 28 Sept 01:30Z), and nobody can liquidate A in between. `liquidate` needs 30 open minutes and an
open market; a `tick` while shut leaves `openSecondsUsed` at 0.

## Builder Code attribution — live on all three writers, 24 Sept 2026

`DATA_SUFFIX` set on host A (Railway variable, then a code upload: one restart), host B and the keeper
(`script/hostb/deploy.sh`, which validates the value on the Mac before copying anything). All three
`/healthz` report `attribution.codes: ["dd7u50nckt5e729f"]`. Host A's first round after the deploy —
[`0x5d3c92ab…605e`](https://www.oklink.com/xlayer/tx/0x5d3c92ab02abb2adbde73babc07a0eed739237f5cd36745c80ba6d123e45605e),
block 71,462,192, 32 s after the deploy finished — carries the suffix; OKX's `ox` decodes its calldata to
`{"codes":["dd7u50nckt5e729f"],"id":0}`, and host B's signed witness for it reads `reproduced: true`.

## All three writers redeployed with the publisher fix — 14 Nov 2026

The publisher change of 25 Sep (`5084983`: a 409 `ObjectLockedByBucketPolicy` on a write-once key means the
object is already archived, as a 412 does) was held back until after the finale; until now all three writers
ran the build of 24 Sep (`bf07536`). Deployed from `8b52f29`, which adds two operational changes and no service
code:

- **The Node base image is pinned by digest**, `node:26-slim@sha256:14bf3eac…4239` (Node 26.8.2), the image the
  VPS cached on 9 Sep and host B and the keeper have run on since. A bare tag is re-resolved at build time, on
  Railway and by the VPS's containerd image store, so a code deploy would also have changed Node (host A had been
  built on 26.10.0; the tag now points at 26.13.1) and pulled a new base onto a disk that was 99 % full. All three
  writers now run 26.8.2.
- **`deploy.sh` takes `SERVICES`** (default `attestor-b keeper w0`, as before), and tags the image each running
  container came from as `<repo>:prev-<image id>` before rebuilding it.

| writer | deployed | code digest | first round or check on the new build |
|---|---|---|---|
| host B | 17:08Z, `SERVICES="attestor-b keeper"` | `sha256:557d2851…ef64` | witnessed host A's rounds of 17:12:02Z and 17:17:04Z, `reproduced: true` |
| keeper | 17:08Z, same run | `sha256:53bf436f…23b5` | reloaded its five open weekend closures from `keeper-state.json`; no `closure-open` or `closure-unwitnessed` at boot |
| host A | 17:22:35Z, `railway up services/attestor --path-as-root --service attestor-a --ci` (deployment `150d4859`) | `sha256:557d2851…ef64` | round evaluated 17:27:35Z, [`0x04dd7aeb…d368`](https://www.oklink.com/xlayer/tx/0x04dd7aeb5fbc3cdb251081739a92efa887bdb95f7a7ec0f431fdaf9c0929d368), block 75,908,221, archived, witnessed `reproduced: true` |

Both keys were loaded, not created (`"created":false`), and host B's witness cursor continued from where it
stopped. Host A missed no heartbeat across either restart, and host B wrote nothing (its nonce stayed 184). The W0
observer was not restarted: its code did not change.

**Host A's volume, 2,048 → 5,000 MB.** Every round keeps its ~83 kB bundle in `/data/outbox`; the volume was
81 % full (1,656.6 MB) and would have filled around 30 Nov, after which host A cannot persist a bundle and so
cannot sign. Applied from `.railway/railway.ts` with `railway config apply`, which also redeployed host A
(deployment `9f1bb97b`, 17:29:58Z, same build); its first round after that, evaluated 17:33:07Z
([`0x65d14dc2…1a92`](https://www.oklink.com/xlayer/tx/0x65d14dc2a27b7503450ddd14b886e262bd7628775a3069236df8753debca1a92)),
was witnessed `reproduced: true`. At about 25 MB a day, 5,000 MB lasts to around April 2027.

**Rollback.** On the VPS the old images are tagged `curb-attestor:rollback-bf07536` and
`curb-keeper:rollback-bf07536` (and `:prev-<id>`); the keeper state, host B's witness state, the two non-secret
env files and all three container logs were saved to `/root/curb-predeploy-20261114T170451Z` first. Host A's
September deployment `016bc550` can be restored with `deploymentRollback` until about 17 Nov 17:22Z.

## Keeper redeployed: it decodes swaps — 16 Nov 2026

From 21 Sept until this deploy the keeper fetched the pools' Swap logs and decoded none of them, so every row
it committed counted zero swaps and its closing VWAP was the last print (DECISIONS D-15). The fixed keeper
decodes them, keeps each closure's swaps and scan coverage in a file per closure, checks each cut against the
venue schedule, and commits that evidence in the bundle (`curb.scorecard.swaps/2`). Only the keeper changed;
host A, host B and the W0 observer were not restarted.

| | |
|---|---|
| release commit | `f65ff53` |
| deployed | 05:37:45Z (boot), `SERVICES=keeper KEEPER_MODE=live SCORECARD=0x3b40…Ef1f bash script/hostb/deploy.sh`, in a quiet window: no closure open, nothing pending, the HK lunch rows settled at 05:05Z |
| code digest | `sha256:d9b02a669c736ef3184fbe1419d828560bba52d5c891f1f63770a342b3ec44d7` (boot line; it is in every new bundle) |
| base image | `node:26-slim@sha256:14bf3eac…4239`, Node 26.8.2, unchanged |
| `SWAP_EVIDENCE_FROM_BLOCK` | **76,038,603**, the head read at 05:40Z with the new keeper running and the old one gone; set by the verifier-only follow-up commit `09dbb07`. Rows read below it are pre-fix; rows read at or above it are held to the swap-evidence checks |
| HEAD digest after `09dbb07` | `sha256:dfaf8cc5…86ec`. The deployed keeper keeps `d9b02a66…44d7`: it never reads that constant |

**Checked after the deploy:** the key was loaded, not created (`0xd3D9…1AF6`, `"created":false`); archive and
paging on; the Builder Code suffix on; no `fatal`, `state-unreadable`, orphaned closure file or `tick-error`.
`/healthz`: live, armed, five assets, the swap scan 5 blocks behind the head with 125 of 125 logs decoded, no
holes, nothing unmatched; clock skew 1 s. No Curb write exists from block 76,038,603 to the check at 05:41Z.
Every one of the 241 rows committed before it was re-verified from its archived bundle with `N` set: all
reproduce as pre-fix rows, and the holiday reopen fallback (E6) applies to exactly the six holiday rows of
D-16 and to no other row.

**Rehearsed first.** The same tree ran in shadow mode (no key, so it could send nothing) on a Mac against the
live chain from 16 Nov 00:20Z, on a copy of the keeper's state. It built the rows of that night's real commits
(US 00:50Z, HK 01:20Z, the HK lunch recess 04:50Z) with their swaps, all `complete`. Every one passed the strict
swap-evidence checks, and the published `curb-verify@0.1.0` reproduced them. Its
`tick-error`s (multicall timeouts) came from the Mac's network: from the Mac the RPCs took 0.5 to 7.5 s at the
median, against 0.06 to 0.2 s from the VPS.

**Rollback.** The old image is tagged `curb-keeper:prev-e64d2a5a86c7`. The old container's log was saved to
`/var/lib/curb/logs/curb-keeper-20261116T053742Z.log.gz` (and copied off the box) and its state to
`/var/lib/curb/keeper/keeper-state.predeploy-20261116T053743Z.json` before the new one started.

**The public text, the same morning,** before any post-fix row exists (both from `8b4743b`):

- `curb-asp`, 06:03Z, `railway up services/asp --path-as-root --service curb-asp --ci` (deployment `86b62aad`;
  replaces `02f64cd2` of 25 Sep). Its copy of the block is set, so the accuracy-record note and the two paid
  routes' descriptions name the rows before block 76038603 (D-15) instead of saying a recess row "can only tie".
  The Dockerfile is now pinned to `node:26-slim@sha256:ec7758ee…aae1`, the base Railway resolved for `02f64cd2`,
  so the rebuild did not move Node. `/healthz` ok after the restart; the three routes still answer `402`.
- The site, 06:05Z, `vercel --prod` from `web/` (deployment `curb-g2g4p7w4z`; replaces `curb-difwshvke` of
  30 Sep): the Scorecard page's D-15 notes, the recess line, the closing-VWAP headline and band sentence, and
  the home page's settle step. Verified on `curb.markets` and in the served bundle.
- The OKX AI marketplace listing (agent #13869), 06:31Z, `onchainos agent update` from the owner account
  (transaction `0x78e2fab9…9175`, block 76,041,663): the descriptions of Closure Discount by Duration (its
  pre-close price is the committed closing-VWAP baseline, the last pool price before block 76,038,603) and
  Reopen Price Accuracy Record (before that block its second baseline repeats the first). Both endpoints passed
  OKX's callability check first, at their listed prices; names, prices and endpoints are unchanged. The text is
  in `script/asp/services.json`.

**The first rows on the new build.** The HK afternoon cut at 07:55:49Z on 16 Nov was the first closure it opened:
all three assets with the cut block hash and the pool read, none suspect. Its rows were committed on Tue 17 Nov at
01:20Z (rows 241 to 243: 163, 158 and 39 swaps during the closure, 5, 10 and 0 in the closing window) and settled at
01:35Z. By 18 Nov 05:05Z twelve rows (241 to 252, the HK overnight and lunch rows of 17 and 18 Nov) were committed
and settled, every one `complete`, with no gaps. The verifier in this repository prints `REPRODUCED` for all twelve,
and `curb-verify@0.1.0` for rows 241 and 250. `skill()` reads (252, 49, 50): 253 rows committed, row 151 never
graded (D-17). The US closures in those two days were all shorter than the 30-minute floor, so they made no rows.

**Seen since, neither caused by this deploy:**

- 13 phantom closures on the US names (capacity at zero while the venue schedule said open). 11 came from 09:20Z to
  09:44Z on 16 Nov, when host A's issuer fetch returned `source-unavailable` on and off for 23 minutes and host A
  sent 20 rounds flipping AAPLx and NVDAx between shut and open; the others were single blips at 17:22Z on 16 Nov
  and 08:05Z on 17 Nov. The keeper abandoned each one before its commit point and paged it at sev-2, as D-15
  describes, and no row came from one. For those minutes the MarketClock on chain showed the asset shut.
- Yahoo answered `429` to every ADR, FX and primary fetch, from `query1` and `query2` alike, at both overnight
  commits (17 and 18 Nov 01:20Z), so those six rows carry `adr-missing` and were signalled from the perp alone. The
  archive shows the same on eight earlier dates since 5 Oct. The same fetch from the keeper's container got `200` at
  05:30Z on 18 Nov.

**`curb-verify` 0.2.0 on npm, 20 Nov 2026.** Published by the user (`npm publish` from `main`, tag `latest`,
shasum `76b9c20b494940b980ba5ec266e2a51f807f6612`, 66 files, the same tarball tested before publishing). Checked from
npm the same day: row 243 (a post-fix row) prints `REPRODUCED`, row 41 (a D-16 holiday row, `NOT REPRODUCED` under
0.1.0) prints `REPRODUCED` with the commit-instant note, and row 151 prints its `TooLate` settled line (D-17). By then
all 24 rows read from block 76,038,603 (rows 241 to 264, to the 20 Nov 04:50Z lunch rows) reproduced with the
verifier in this repository.

## MarketClock covers the six US names Morpho lends against — 21 Nov 2026

Morpho's X Layer deployment (`0xeb00C490E888286357dC5B0a35D37D9260D11Ab5`) opened eight xStock/USDC markets on
4–5 Nov, priced by Chainlink's 24/5 feeds; MarketClock covered two of their collateral tokens. The other six were
registered from `curb-deployer` (the admin) with `script/registry/register-us6.sh`, which re-checks each row on chain
and simulates it before sending. `registerAsset` is permanent: MarketClock has no way to remove an asset.

| wrapper | raw (`asset()`) | MIC | tx | block |
|---|---|---|---|---|
| wSPYx `0xE7E553Cd…CB540` | `0x90A2a4c7…dD48` | ARCX | `0xe86ff2b0f60d346f6c329f1ef0be73b00e0e8d3567509d2faf4c52e25324537c` | 76,502,117 |
| wQQQx `0x4C1AE29c…01f7` | `0xa753A739…50af` | XNAS | `0xd20e5c8e858c00f05b6c06a6033fc8391f37cead70d7fa61a07b69ee498bfda1` | 76,502,124 |
| wGOOGLx `0xf8c5308F…Caa6f` | `0xe92f673C…803F` | XNAS | `0xc0ceaf20f0d09c66e2d1a8005a624bd3d1c420c42704d650be5342026cfd06c1` | 76,502,130 |
| wCRCLx `0xb11134F1…50e8` | `0xfEbDEd1B…DeCEB` | XNYS | `0xddb1354144fc5cff7fedb9f531837143266417ffea3042e44fc81910afd85ae0` | 76,502,137 |
| wSPCXx `0x8e2eeD8b…9072` | `0x68fa48B1…Ce28` | XNAS | `0x23c5c932526a3bc089b4f3efb1fb81c5eda6257beacf3ad92c592108e279e748` | 76,502,143 |
| wTSLAx `0xc3FdBe3A…1171` | `0x8aD3c73F…7Cf0` | XNAS | `0x45ce781b04396cc2000bfb411412b27416f66dbe173146c427dac67065a030e5` | 76,502,149 |

All `hoursMode` 1 (TwentyFourFive), as wNVDAx and wAAPLx. Each MIC is the issuer's own `trading.exchange.mic`; the
issuer's ARCX and XNYS schedules have the same sessions and holidays as XNAS (checked that day). The attestor reads
only the MIC from the registry and takes the hours from the issuer. About 76,900 gas each at 0.02 gwei.

**Checked after:** host A logged `cohort-changed` 6 → 7 at 14:26:00Z and 7 → 12 at 14:27:03Z, and its round at
14:27:10Z (`0x02d1aa09…d464`, block 76,502,194) carried all twelve claims, every one CLOSED for the weekend; host B
followed the same cohort and witnessed that round. `regime()` reads CLOSED and `MarketClockStatus.marketStatus` 5 for
the new wrappers, with the next transition at the Monday 01:00Z reopen, as for wNVDAx. The keeper is unaffected: it
reads the registry at boot and marks only wrappers with a Scorecard price source, which the six do not have, so they
get no Scorecard rows. curb-asp re-reads the registry every 10 minutes and lists them with `pool: null`.

**Cost.** A heartbeat round now uses about 474,800 gas against 253,700 with six assets. At about 270 rounds a day
host A's 0.133 OKB lasts to about 11 Jan 2027; it needs about 0.06 OKB to run to the end of January.

**Deployed the same day:** curb-mcp (`railway up . --path-as-root --service curb-mcp --ci` from `services/mcp`,
Railway project `curb-mcp`, deployment `d0a7b8b0`; its input whitelist in `services/mcp/src/assets.ts`, `eb4eef6`).
`curb_regime` with no symbol answered twelve assets on their own MICs. The site (`vercel --prod` from `web/`,
deployment `curb-3i6sp9y8m`, from `a91da70`): /clock shows twelve rows; `venueFor` puts ARCX and XNYS on the US
table instead of falling through to HKEX; the Scorecard page reads `priceNow` only for its own cohort.

## OKX.AI listing rejected: the Broker key's trial plan had expired — 23 Nov 2026

On 23 Nov OKX.AI set agent #13869 to "Listing rejected" (not listed), with the same reason on all three services:
a buyer paid and nothing was delivered; document each call parameter's name, type and an example; make the error
messages guide the caller; resubmit. At 17:16Z six paid calls, two per route, had each failed in curb-asp with
`verify-error … Broker verify failed: OKX verify failed: 401`; the buyer got `503 broker-unavailable` ("the payment
was not charged") and nothing settled.

**Cause.** The Onchain OS developer project behind curb-asp's key (dev portal, developer wallet `0xacaf…e490`,
"Project 01") was on the Trade API **Trial plan, 60-day validity**, created about 22 Sept; it expired between the
16 Nov boot (whose `/supported` handshake passed) and 23 Nov, and OKX disabled the project's API keys. The Broker
then answered every signed call with HTTP 401, code `50125` "Your API key or regions have no access to current
services" (a fake key from the same network gets `50114`, so the key was known and only its access was gone).
`script/asp/okx-key-check.mjs` reproduces both calls and prints only OKX's verdict, never the key.

**Fix.** The user moved the developer account to the **Startup** tier (no monthly fee; its API fee is a revenue
share on trades routed through the Trade API, which Curb does not use) and accepted OKX's OnchainOS Technical
Service Agreement. The same key works again: `/supported` 200, `/verify` reaches payment validation (`30001 invalid
params` on an empty payment). No new key, no Railway change.

**Checked end to end, 23 Nov 19:39Z:** a team-to-team $0.01 call, `onchainos payment quote` then `payment pay` on
`/v1/closure-calendar?symbol=wTCENTx&horizonDays=7` from the Agentic Wallet `0x055b…7105` (CLI account "Account 1",
switched back to "Account 2" after). curb-asp logged `paid`, receipt `0x62494edd…0254`; settlement
`0x0dec59feb6201b13bc34b307b5d9ed1c72580c628008c4a87ca662ed90d00919`, block 76,693,720, status 1: 10000 USD₮0 units
from `0x055b…7105` to curb-revenue `0x277c…6068`. It proves the rail, not demand.

**Error guidance, the same evening:** curb-asp `2960eeb`, `railway up services/asp --path-as-root --service curb-asp --ci`.
Every JSON error body keeps its `error` code and fields and gains `message` (what was wrong, what to change, and
whether anything was charged) and `docs`; a priced route's own parameter refusals also name the route's
`parameters` and a working `example`. 166 tests in four timezones. Live: `?symbol=GME` and `?horizonDays=99` get the
guidance, the bare call still 402s, `/healthz` payments ready.

**The listing, updated and resubmitted.** OKX already stored a schema per service, but with no descriptions, the
numeric parameters as strings, and no `symbol` on the accuracy record. From "Account 1", after `agent a2mcp invoke
--verify` on each (callable; fee quotes 0.01, 0.05, 0.1 USDT) and `validate-listing` (pass, no findings), one
`agent update` (tx `0xa82e9cc410a602216fd887490983cb726affd8239e1bc869483b59798384d8c9`) set, with names,
descriptions, endpoints, prices and GET unchanged:

| service | required | optional | reqExample |
|---|---|---|---|
| Closure Calendar (40892) | `symbol` string, `horizonDays` integer 1–14 | | `{"symbol":"wTCENTx","horizonDays":7}` |
| Reopen Price Accuracy Record (40893) | `limit` integer 1–200 | `symbol` string (graded assets) | `{"limit":50}` |
| Closure Discount by Duration (40894) | `symbol` string (graded assets), `minMinutes` integer 30–10080 | | `{"symbol":"wTCENTx","minMinutes":30}` |

Each property carries a description with its allowed values and an example. `agent activate --preferred-language
en-US` then resubmitted the agent: `submitApproval` success, and `get-my-agents` reads "Listing under review".

## Both attestor hosts redeployed: one failed fetch no longer shuts an asset — 26 Nov 2026

From `fa20068` (DECISIONS D-18). When one asset's issuer fetch hit the 3 s limit twice, host A wrote that asset
shut and reopened it two ticks later: 74 false closures of an open asset in the week to 26 Nov. The attestor now
reuses that asset's last good answer while it is inside `derive/3`'s committed 60 s window, and never within 7
minutes before or 3 minutes after a scheduled change (`services/attestor/src/carry.ts`). No method version
changed. Deployed while all twelve assets read CLOSED (the US holiday, and Hong Kong overnight), so neither restart
could write a wrong open or close.

| host | deployed | code digest | first check on the new build |
|---|---|---|---|
| host B | 17:39:13Z, `SERVICES=attestor-b bash script/hostb/deploy.sh` | `sha256:d1ffdf70…2876` | key loaded (`"created":false`), armed, witness cursor continued; witnessed host A's round in block 76,946,013 (still the old build), `reproduced: true` |
| host A | 17:45:38Z (boot), `railway up services/attestor --path-as-root --service attestor-a --ci` (deployment `1a30f9c0`) | `sha256:d1ffdf70…2876` | key loaded, not created; first round evaluated 17:49:17Z, `0xb9f797770b620e23552310b60e305f3b3f48c70fe3cacbea22b5929c43475536`, block 76,946,324 |

**The first round on the new build reused an answer.** AAPLx's fetch hit the limit twice in that tick
(`asset-carried`, age 37.4 s). Its bundle's FETCH_LOG holds the reused fetch's entry (seq 105, ok, 37.4 s before
the evaluation) and then the two failed attempts (seq 129 and 130, `AbortError`); the AAPLx claim is the reused
body's own `period=closed cap=0` with no degraded flag, where the old build would have written
`source-unavailable`. Host B witnessed it `reproduced: true`, labels consistent, its own reading in agreement, and
`npx -y curb-verify@0.2.0 tx 0xb9f79777…5536` prints `REPRODUCED`.

**Checked before the deploy:** 185 attestor tests in four timezones (12 new); seven rounds built against the live
issuer and chain with failures injected (two timeouts, a 503, a 404, and a failure lasting past the window), each
`REPRODUCED` by `curb-verify` 0.2.0 from npm, and a carried one by 0.1.0.

**To watch for:** `asset-carried` in host A's log and `carry.total` on `/healthz` count the reuses. A
`source-unavailable` claim should now appear only inside a dense window, after a second failed tick, or after a 4xx.

**Rollback.** `CARRY_LAST_GOOD=false` on either host restores the old rule without a code change. Host B's previous
image is `curb-attestor:prev-0811273bb2d3`; host A's previous deployment is `9f1bb97b`.

## ReopenPointer moves off the laptop: `curb-pointer` on the VPS — 6 Dec 2026

Until now `ReopenPointer` (`0x85AB0FebdFa7201E65eA01bd3e4CC6F9c0Ac4471`) was only fed by `script/w3/poke.sh`, run by
hand from the Mac with the curb-desk key. Its last observation was wTCENTx on 25 Sep 2026 07:55Z, and the other
four wrappers had never been observed. The 16 Nov catch-up plan put this move "from 1 Dec".

`services/pointer` is the same rule as `poke.sh`, as a service (`src/decide.ts`, 11 tests, run under three TZs):
- shut (`primaryCapNow == 0`) while the pointer says open: `observe`, to witness the shut;
- shut and never witnessed shut: `observe`;
- shut, MarketClock's `nextTransitionAt` within 180 s and the last shut witness older than that: `observe` again,
  so a reopen is bracketed in minutes, not hours;
- open while the pointer says shut: `observe`, which witnesses the reopen and advances the epoch;
- open, latest epoch unprinted, inside `[openedAt + 300 s + 5 s, openedAt + 300 s + 30 min]`: `recordPrint`;
- UNKNOWN (stale clock): nothing.

Each action is simulated first (a revert costs nothing and is retried after 30 s), then sent through the keeper's
byte-identical `sender.ts` (deploy.sh checks this) with the Builder Code `dd7u50nckt5e729f` (ERC-8021).

| container | image | limits | exposure | signs as |
|---|---|---|---|---|
| `curb-pointer` | `curb-pointer` (`services/pointer`) | 384 MB, 0.5 CPU, read-only rootfs, all caps dropped, uid 10001 | `127.0.0.1:8093` only (`/healthz`) | `0x3C38E810288a34952d9972f52464C4634229240c` |

- **Deploy:** `SERVICES=pointer bash script/hostb/deploy.sh`. It is never in the default service set, so other
  deploys do not restart it.
- **Config and secrets:** `/etc/curb/pointer.env` (wrappers, RPCs, tick 10 s), `/etc/curb/pointer.secret.env`
  (keystore password, generated on the box, never shown) and `/etc/curb/pointer.alerts.env` (`HC_URL`, created
  empty).
- **First boot was OOM-killed at 160 MB** while encrypting the new key. ethers' scrypt needs about 128 MB on top
  of Node. Nothing was written, and the cap is now 384 MB like the keeper's.
- **Live at 17:16Z** with key `0x3C38…240c` (created on that boot). It waits, sending nothing, until the address
  holds at least 0.0001 OKB.
- **Funding:** 0.01 OKB from the team. Expected spend is about 40 small transactions a day.
- **Rollback:** `docker rm -f curb-pointer` on the box. The pointer contract needs nobody, so stopping the service
  only stops the observations.
- **First US reopen recorded, 14 Dec 2026:** wNVDAx epoch 1: shut witnessed 00:57:15Z, reopened 01:00:33Z (block
  78,440,997), print 129.515821589196688090 at 01:05:43Z. wAAPLx epoch 1: shut witnessed 00:57:18Z, reopened
  01:00:35Z (block 78,440,999), print 341.163710797181058898 at 01:05:54Z. Prints are Scorecard's `priceNow`,
  USD per whole wrapper share. The six US names registered on 21 Nov have no pointer record.

## MarketHoursOracle: one guarded oracle per Morpho xStock market — 13 Dec 2026

**Superseded on 14 Dec 2026 by the second version (next section).** These eight stay on chain and still answer.

`src/adapters/MarketHoursOracle.sol` ([docs/MARKETHOURS_ORACLE.md](MARKETHOURS_ORACLE.md)). Each one wraps the live
MorphoChainlinkOracleV2 of one of the eight xStock/USDC markets on Morpho X Layer (`0xeb00C490E888286357dC5B0a35D37D9260D11Ab5`).
It returns that oracle's price unchanged, and reverts only while MarketClock is watching AND:
- MarketClock says shut and the feed has been still for 15 min; or
- MarketClock says open and the feed has been still for 60 min; or
- a multiplier blackout is running.
It falls back to the live oracle when the clock is stale, after 120 h, or once the guardian switches it off.
Nothing points at these oracles yet: using one means a new Morpho market, which a curator then allocates to.

`script/DeployMarketHoursOracle.s.sol`, run by the lead with `curb-deployer` (`0x78a5…f809`, also each oracle's
`GUARDIAN`). Blocks 78,419,364–78,419,370, 6,693,984 gas, 0.000134 OKB. All eight verified on Sourcify (exact match).
The script checked every pinned address against Morpho's `idToMarketParams`, `BASE_FEED_1` and MarketClock's
registry before signing, and read each oracle back after.

| market | MarketHoursOracle | wraps (live oracle) |
|---|---|---|
| wSPYx | `0x4732D11Fee4FdD706dEac3Ef45Ba59f7F48B3545` | `0xB03Fa908cd4BaD0fa962929cdc53716Eff94b810` |
| wQQQx | `0x06E8d050b296cAF65044F68950DFEF45B0ac4A9a` | `0x110e7de022cb034d017806AA97d9B69B2023A61c` |
| wNVDAx | `0x99D1b2e1c7A469B28eEa25D3AA73A00AA7146EBe` | `0x787f5aCC336AFB68f72F125a5E20B0f0849E27dd` |
| wCRCLx | `0x35013A05ea2a977D50fE2659df9F9F0044EB228D` | `0xd458331982c8B9396375da9181b2CA11461B1450` |
| wGOOGLx | `0x9Af44fd97edC7D0c2BD311917c31813F4fca49b2` | `0x40d4877fEDdc2bbAD31B1F5c33E724e33C5bc41B` |
| wSPCXx | `0x2e23bb99dE42c07B924E22FdD4E104902D487533` | `0xdcBE41153A5105C6e5da97907cCc6fdb6EEEA7e1` |
| wAAPLx | `0x3Aa375F46C9363921FD1fB6Fa95Ce35D610A1896` | `0x585Af97E05c0403a21B35664aE56Faa006F96A1C` |
| wTSLAx | `0xa00219dC4dd8D7EC919ea61de3EE6eDa180B0e55` | `0x6290DD1F38FEbAc7B85b9E317086E907303587c3` |

- **Read back at 19:05Z, 13 Dec 2026 (a Sunday):** every one returned `check()` = (4 REFUSED_MARKET_SHUT, about 151,500 s,
  1 CLOSED), `guardOff` false. The feeds last moved about 00:47Z Saturday. This is what the rule is for.
- **Rollback:** none needed. Nothing uses them. The guardian's `switchOff()` makes any one of them a plain pass-through.

## MarketHoursOracle, second version: two windows for rule 2, and a fallback for an unreadable feed — 14 Dec 2026

Eight new oracles, one per market, replace the eight of 13 Dec as the ones to use
([docs/MARKETHOURS_ORACLE.md](MARKETHOURS_ORACLE.md)). The first eight stay on chain. Nothing pointed at them, so
nothing had to move. What changed in the contract:
- **Rule 2 has two windows.** MarketClock says open and the feed has been still for 60 min in the regular session,
  or for 4 h in the extended and overnight sessions (`STALE_OFF_HOURS`). Replayed, the single 60-minute window
  refused 15 transactions on nights when the feeds were only slow.
- **A feed the oracle cannot read no longer stops it.** It prices instead (`check()` verdict 7). A gas floor
  (`NotEnoughGas`) stops a caller from forcing that by starving the read.
- Rules 1 and 3, the 120 h limit and the guardian's one-way switch are unchanged.

`script/DeployMarketHoursOracle.s.sol`, run by the lead with `curb-deployer` (`0x78a5…f809`, also each oracle's
`GUARDIAN`). Blocks 78,438,279–78,438,285 (00:15:15–00:15:21Z), nonces 63–70, 7,088,144 gas, 0.000142 OKB. All eight
verified on Sourcify (exact match, creation and runtime). Windows: `STALE_WHEN_SHUT` 900 s, `STALE_WHEN_OPEN`
3,600 s, `STALE_OFF_HOURS` 14,400 s, `MAX_PAUSE` 432,000 s.

| market | MarketHoursOracle (second version) | wraps (live oracle) | deploy tx |
|---|---|---|---|
| wSPYx | `0x75C4abb4801Bbf433c268ABA9F5421Ee7c8e8DfA` | `0xB03Fa908cd4BaD0fa962929cdc53716Eff94b810` | `0xa009f1a6b8ac4f556bbcc3cb83c0ce5f31d1fe4e96ffc3f911f82bec985182cf` |
| wQQQx | `0x1A3eefEb9a14872d552E2441cA97d46ab514AB75` | `0x110e7de022cb034d017806AA97d9B69B2023A61c` | `0xb2fd7cfcd089fbef86f3c874076a0cb7688839164cfbc7ed4520598b3a17f469` |
| wNVDAx | `0xDCE0D614343b36E015eB792cAf3Fc1111928556a` | `0x787f5aCC336AFB68f72F125a5E20B0f0849E27dd` | `0xed9167f7bf6997278334cdde73c99fb31ed41b35ea86e4e312a8bceddfec51ba` |
| wCRCLx | `0x392b04f7E5515d8eF9713008C40c25161BebcCB8` | `0xd458331982c8B9396375da9181b2CA11461B1450` | `0x82922e950b4340d74d5ec7396924e613b565ef28269b2cdf98a42b9dc54bd6af` |
| wGOOGLx | `0xf2801daF033aaAa65c8485B48f7C4229288D51F5` | `0x40d4877fEDdc2bbAD31B1F5c33E724e33C5bc41B` | `0xffd4f85c92b3c0c79b216bfb82560f8fb659db29118fe2492c7c0ba72bd88df6` |
| wSPCXx | `0x96f72D0B8e649939D967B5Dda1ec6fF8896B0ED0` | `0xdcBE41153A5105C6e5da97907cCc6fdb6EEEA7e1` | `0x45190b4080a174b0de9c0661df01fbaff6fcf621f99ce07e51c286f43375079a` |
| wAAPLx | `0x384c0320d2bC3b94d01b34616d7A2330d155Fd11` | `0x585Af97E05c0403a21B35664aE56Faa006F96A1C` | `0x285d054248fa6c91bcb5a7f38d5fdcc446c469d4b793c5b4d3417f5f73c473a6` |
| wTSLAx | `0xaf4CdB1868e465041F2a53b35ceF8E7870DFF863` | `0x6290DD1F38FEbAc7B85b9E317086E907303587c3` | `0x878ad2a273562b00a52ef1c16adaf49c03b8bb712391679641434600bdeec9b4` |

- **Read back at 00:28:45Z, 14 Dec 2026 (block 78,439,089; Sunday evening in New York, venue still shut):** on every
  one, `BASE`, `FEED`, `CLOCK`, `WRAPPER`, `GUARDIAN` and the four windows equal what the script was given;
  `guardOff` is false; `basePrice()` equals the live oracle's `price()`; `check()` = (4 REFUSED_MARKET_SHUT,
  170,904–176,882 s, 1 CLOSED); and `price()` reverts `MarketShut` with that same feed age.
- **First reopen, 14 Dec 2026 01:00Z:** all sixteen oracles (both versions) went from refusing to pricing in the
  block of their feed's first update, 01:00:18–01:00:52Z (blocks 78,440,982–78,441,016). That was at most 40 s after
  MarketClock said open; the per-market table is in [MARKETHOURS_ORACLE.md](MARKETHOURS_ORACLE.md).
- **Rollback:** none needed. Nothing uses them. The guardian's `switchOff()` makes any one of them a plain pass-through.

## Offchain services — Railway project `curb` — 14 Sept 2026

Managed as code in `.railway/railway.ts` (`railway config plan` / `apply`). Region and restart policy below
were **read back from the live deployment manifest**, not assumed — an earlier `railway.json` was silently
ignored for new services.

| service | region | restart | public URL | role |
|---|---|---|---|---|
| `attestor-a` | `sin` (Singapore) | ALWAYS, no deploy overlap | https://attestor-a-production.up.railway.app | Host A for MarketClock. **Live** since 14 Sep 11:46:41Z, signing as `0x842e…eEC4`. |
| `w0-observer` | `sfo` (US West) | ALWAYS | none | W0 evidence: issuer API across HKEX and US boundaries, every 5s in transition windows. |

### Host B: Tencent Cloud Silicon Valley (`Sonar-VPS2`), deployed 14 Sept 2026 13:47Z

Deployed with `script/hostb/deploy.sh`, which is idempotent and touches nothing else on the box.

| container | image | limits | exposure | role |
|---|---|---|---|---|
| `curb-attestor-b` | `curb-attestor` (same source as host A) | 384 MB, 1 CPU, read-only rootfs, all caps dropped, uid 10001 | `127.0.0.1:8091` only | `MODE=standby`: witnesses and EIP-712-signs every MarketClock round, and writes only when the chain shows host A missed. Signs as `0x50Fa…39fB`. |
| `curb-w0-observer` | `curb-w0-observer` | 96 MB, 0.25 CPU | none | Second W0 witness from a different provider and CDN edge. |

Endpoints (on the box for now; public once the domain exists): `/healthz`, `/witness/<inputRoot>.json`,
`/witness/tx/<txHash>.json`.

**Both hosts redeployed 20 Sep 2026 with `derive/3`** (host B 22:21Z, host A 22:22Z — B first, so the
witness understands the new method before the writer emits it). First derive/3 round: block 71,173,967,
tx `0x20dd8be0…`, witnessed reproduced with an agreeing independent reading. See DECISIONS D-9.

**Earlier, both hosts were redeployed 14 Sep 19:15Z** with the fixes from the fourth review round: takeover
starvation, scan-health paging, height-based alarm recency and severity-aware alarm cooldown. Code digest
`sha256:1a1e61b0883038791d0cc4451b67cb43fbd47f4d6919fb34eebbe3deb48c4ec6`. Host A's first round on it is
block 70,644,517 (tx `0x8dde6404…`). Host B witnessed it: `reproduced`, labels consistent, `observation: AGREE`,
witness lag 0 blocks.

**Earlier redeploy, 14 Sep 18:23Z**, on the code that passed three adversarial review rounds (110 tests ×
4 timezones), code digest `sha256:4be6f72542057149ae2bb8d9531ec9c638444d7cf0942de56a3bb91e159bc040`. First round
after the redeploy: host A at block 70,641,273 (tx `0xa2c51100…`). Host B witnessed it: `reproduced: true`,
`labelsConsistent: true`, `observation: AGREE`, evaluated 0.9 s before the write. The EIP-712 signature was
verified off-box and recovers to `0x50Fa…39fB`.

**Verified after the first deploy (13:47Z):**
- It backfilled and witnessed every round since block 70,617,365, and every one reproduced.
- Round 1 is flagged only for its uncommitted label.
- Its independent reading agreed with host A's live rounds.
- No restarts, and 64 MB resident.
- It was not armed at first (`isAttestor=false`, zero balance). **Armed 14 Sep 20:02Z**: enabled by `setAttestor` (block 70,647,127) and funded 0.02 OKB (block 70,647,370). Since then `/healthz` reports `armed: true`.

`attestor-a` endpoints:
- `GET /healthz` — liveness, mode, whether this host's key is a registered attestor, last round.
- `GET /rounds/<inputRoot>.json` — the full evidence bundle for a round, served immutable.

**Verified end to end on 14 Sep 09:05Z:** host A published a shadow round; its bundle was fetched over
HTTPS from a different continent and re-derived with `verifyBundleOffline` under `TZ=Pacific/Kiritimati`,
reproducing root `0x94cca239…c79738` and every claim exactly.

**Pre-go-live dry run (08:08Z):** a live round simulated with `eth_call` `attestBatch` from the registered
attestor succeeded; `eth_estimateGas` 492,319; the same call from an unregistered address reverts
`NotAttestor()`.

### `curb-keeper` — Sonar-VPS2, live 21 Sept 2026 15:17Z

Container `curb-keeper`, `127.0.0.1:8092`, same hardening array as host B: `--restart always`,
read-only rootfs, all capabilities dropped, uid 10001, 384 MB cap, no inbound port off localhost.
Deployed by `script/hostb/deploy.sh`, which now ships three services.

- Key `0xd3D9Bf9Ff2A80Aa13D9C0299fadc9775343a1AF6`, generated **inside the container on the box**,
  encrypted with a password generated on the box. Neither ever left it, and the Mac is not in the
  critical path of a service that has to act at 03:55Z.
- `MODE=live`, `COMMIT_LEAD_S=600`, `COMMIT_FLOOR_S=120`, `SETTLE_DELAY_S=300`, `MIN_CLOSURE_S=1800`.
- `/healthz` reports `armed` only when the chain agrees it is a keeper and it holds gas.
- `/marks/<inputRoot>.json` serves each published evidence bundle, write-once and immutable.

**What it does each 30-second tick:** reads `primaryCapNow` and `stateOf` for all five assets in one
pinned Multicall3; reads every pool's `slot0`; scans Swap logs for all five pools in one paged
`eth_getLogs`; opens a closure when capacity hits zero; accumulates that closure's swaps to disk;
and, ten minutes before capacity is due back, builds the mark bundle, fsyncs it, and calls `commit`.
After the reopen plus `SETTLE_DELAY` it calls `settle(id)`. **Correction (16 Nov 2026, D-15):** until 16 Nov 2026 the
scan fetched the logs and then failed to decode every one, so no swap was accumulated for any closure, from
the first tick on 21 Sept to the deploy at block 76,038,603.

**Four rules it will not break, each of which costs rows:**

1. **A stale MarketClock stops everything.** `primaryCapNow` reads zero when an attestation is older
   than 30 minutes — conservative for a lender, but for the keeper it is "we stopped looking", not
   "the market shut". Committing off it would invent a closure. The asset is skipped and paged.
2. **A closure whose start was not witnessed is not marked.** After a restart there is no observed
   last print, and the "mid at the cut" would really be a mid from the middle of the closure.
3. **Closures under `MIN_CLOSURE_S` are not marked.** The issuer ends every period 300 s early, so a
   US name shows a five-minute capacity gap at each session boundary. Real, but empty: the mark would
   equal the last print by construction and `skill()` counts strict wins, so each would be a
   guaranteed tie padding the record. **Correction (16 Nov 2026, D-15):** "by construction" is wrong. A
   mark with no cross-market term is the last print moved by half the pool's drift, and these pools
   trade through the gap. The rule stands for a different reason: the commit is due 120 to 600 s
   before the reopen, so a mark for a five-minute gap would be committed within a tick of the cut,
   with almost no closure behind it, four times each weekday per US name.
4. **The commit is frozen and retried byte for byte.** Rebuilding after a lost receipt would change
   `inputRoot`, hence the closure id, and a commit that had actually mined would become a second row
   for the same closure — double-counted forever. A retry either lands the same row or is refused
   `ClosureExists`, which is proof the first one mined.

### Monitoring and paging — healthchecks.io, wired 21 Sept 2026

Ping URLs are the credential (anyone holding one can ping or fail a check), so they live only in
root-owned `0600` files on their host: `/etc/curb/attestor-b.alerts.env`,
`/etc/curb/keeper.alerts.env` and `/etc/curb/w0-observer.alerts.env` on the VPS, and Railway's sealed variables for host A and its observer.
They are not in this repo.

| check | period / grace | pinged by | meaning |
|---|---|---|---|
| `attestor-a` | 5 min / 3 min | host A, on every round | the writer is alive |
| `attestor-b` | 2 min / 3 min | host B, once a minute on a healthy tick | the witness/failover is alive |
| `w0-observer` | 5 min / 2 min | Railway observer, every successful poll | US-West evidence is still being collected |
| `w0-observer-vps` | 5 min / 2 min | VPS observer, every successful poll | the independent second witness is still collecting |
| `keeper` | 5 min / 3 min | `curb-keeper`, on every successful tick (30 s) and on every commit and settle | closure marks are still being published |
| `curb-alarms` | 30 days / 1 day | host B only when something is wrong | the paging channel |

`curb-alarms` never pings on success, so "Never" against its last ping is the healthy state. Host B sends
`/fail` for sev-1 (it wrote a takeover round, a round failed to reproduce, a write came from an address
outside the expected set, the witness loop stalled) and `/log` for sev-2, which records an event without
notifying. An undelivered sev-1 is queued, persisted and retried every tick, so a single failed delivery
cannot lose a page.

Both integrations — **email and Pushover at emergency priority** — are attached to all five checks.
Emergency priority repeats until acknowledged and ignores silent mode.

**Verified 21 Sep:** all four liveness checks pinging within a minute; the `HC_ALARM_URL not set` boot
warning gone from host B; one sev-2 test event accepted by `curb-alarms` (no notification, by design). A
sev-1 test was deliberately NOT fired, since that is the emergency channel.

**Known gap:** Pushover is registered only on the MacBook, so emergency pages do not yet reach a phone.

### MarketClock goes live — 14 Sept 2026

| event | block | UTC | tx |
|---|---|---|---|
| host A enabled (`setAttestor`) | 70,617,176 | 11:43:32 | [`0x982af160…`](https://www.oklink.com/xlayer/tx/0x982af1608c30833a5cefedc9664033dc889162646da5d0f8c57f700fcc96f817) |
| **first attestation ever** (6 assets, gas 487,296) | 70,617,365 | 11:46:41 | [`0x8e87d0f0…`](https://www.oklink.com/xlayer/tx/0x8e87d0f08af4025a742c377dce985449b3b131b3a61e64b0bb793b822fcd47e1) |
| steady-state heartbeats (gas ≈253k, every ≈5.5 min) | 70,617,695 → 70,619,011 | 11:52 → 12:14 | 5 rounds |
| **first `derive/2` round** — cap unit corrected (gas 258,818) | 70,619,137 | 12:16:13 | [`0xaec29e1a…`](https://www.oklink.com/xlayer/tx/0xaec29e1a3dfd80a85581d387b1a0e01ed323cbcaf74440b2298bf6e55e6eb9bd) |

> **Erratum.** Rounds in blocks 70,617,365–70,619,011 wrote the issuer's cap in cents into MarketClock's
> whole-dollar field, overstating primary capacity 100x. Regimes were correct. Fixed from block 70,619,137.
> Full record and re-derivation: `docs/DECISIONS.md` D-7.

**Verified after the fix:** all 7 rounds re-derived from the root in their own calldata, and every claim
reproduced under the method each committed. After the fix, `primaryCapNow(wNVDAx)` = 1,000,000 and
`regime(wNVDAx)` = 3 (EXTENDED). `regime(wTCENTx)` = 1 (CLOSED) and `primaryCapNow(wTCENTx)` = 0.
