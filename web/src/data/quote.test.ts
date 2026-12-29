/** node --test --experimental-strip-types web/src/data/quote.test.ts */
import { test } from "node:test";
import assert from "node:assert/strict";
import { encodeFunctionData, parseAbi } from "viem";
import { CHECK_ASSETS } from "./check.ts";
import { quoteCalldata, quoteCoin, sideOf, toQuoteUnits, toTokenUnits, uniswapUrl } from "./quote.ts";
import { committed, allowanceFor, freeBalance, type Desk, type OrderView } from "./orders.ts";

const [nvidia, tesla, , , nasdaq] = CHECK_ASSETS as unknown as [(typeof CHECK_ASSETS)[0], (typeof CHECK_ASSETS)[0], unknown, unknown, (typeof CHECK_ASSETS)[0]];
const w = (n: bigint) => n.toString(16).padStart(64, "0");

test("the quoter calldata is what viem encodes", () => {
  const abi = parseAbi(["function quoteExactInputSingle((address tokenIn, address tokenOut, uint256 amountIn, uint24 fee, uint160 sqrtPriceLimitX96) p) returns (uint256, uint160, uint32, uint256)"]);
  const viem = encodeFunctionData({ abi, args: [{ tokenIn: quoteCoin(nvidia), tokenOut: nvidia.wrapper, amountIn: 1_000_000_000n, fee: 500, sqrtPriceLimitX96: 0n }] });
  assert.equal(quoteCalldata(quoteCoin(nvidia), nvidia.wrapper, 1_000_000_000n), viem.toLowerCase());
});

test("a buy and a sell are priced per token over the whole order", () => {
  // The live answer of 29 Dec 2026: $1,000 bought 7.02313... wNVDAx with spot near 142.27.
  const buy = sideOf("buy", w(7_023_137_000_000_000_000n) + w(1n), 1_000_000_000n, 142.27)!;
  assert.ok(Math.abs(buy.each - 142.3865) < 0.001);
  assert.equal(buy.out, 7.023137);
  const sell = sideOf("sell", w(999_200_000n), 7_028_888_732_691_361_000n, 142.27)!;
  assert.equal(sell.out, 999.2);
  assert.ok(sell.each < 142.27);
});

test("no answer, nothing out, or a price far from the pool's is not a quote", () => {
  assert.equal(sideOf("buy", null, 1n, 1), null);
  assert.equal(sideOf("buy", "", 1n, 1), null);
  assert.equal(sideOf("buy", w(0n), 1_000_000n, 142), null);
  // $10M into a pool holding 3,000 tokens: the quoter returns what there was and doesn't say it ran out.
  assert.equal(sideOf("buy", w(3_000n * 10n ** 18n), 10_000_000n * 10n ** 6n, 142), null);
});

test("amounts become exact integers", () => {
  assert.equal(toQuoteUnits(250.5), 250_500_000n);
  assert.equal(toQuoteUnits(0.07), 70_000n);
  assert.equal(toTokenUnits(1000, 142.27) / 10n ** 14n, 70_288n);
});

test("the Uniswap link names the pair, the side and the amount", () => {
  const buy = new URL(uniswapUrl(nvidia, "buy", 1000, 142.27));
  assert.equal(buy.origin + buy.pathname, "https://app.uniswap.org/swap");
  assert.deepEqual(Object.fromEntries(buy.searchParams), { chain: "xlayer", inputCurrency: quoteCoin(nvidia), outputCurrency: nvidia.wrapper, value: "1000", field: "input" });
  const sell = new URL(uniswapUrl(tesla, "sell", 250.5, 440.1));
  assert.equal(sell.searchParams.get("inputCurrency"), tesla.wrapper);
  assert.equal(sell.searchParams.get("outputCurrency"), quoteCoin(tesla));
  assert.equal(sell.searchParams.get("value"), "0.569189");
  assert.equal(new URL(uniswapUrl(nasdaq, "sell", 0.01, 620)).searchParams.get("value"), "0.000016129");
  assert.notEqual(quoteCoin(nvidia), quoteCoin(tesla));
});

const order = (o: Partial<OrderView>): OrderView => ({
  id: 0, asset: nvidia, amountIn: 100_000_000n, placedAtMs: 0, deadlineMs: 2000, maxPremiumBps: 50, regularOnly: false, status: "open", verdict: "market-shut", ...o,
});

test("open orders in the same coin share one allowance and one balance", () => {
  const orders = [
    order({}),
    order({ amountIn: 50_000_000n }),
    order({ asset: tesla, amountIn: 999_000_000n }), // USDC
    order({ status: "filled", amountIn: 999_000_000n }),
    order({ status: "cancelled", amountIn: 999_000_000n }),
    order({ deadlineMs: 999, amountIn: 999_000_000n }), // expired
  ];
  const desk: Desk = { block: 1, nowMs: 1000, maxOrder: 1_000_000_000n, orders, committed: committed(orders, 1000), coins: { USDG: { balance: 160_000_000n, allowance: 200_000_000n }, USDC: { balance: 0n, allowance: 0n } } };
  assert.deepEqual(desk.committed, { USDG: 150_000_000n, USDC: 999_000_000n });
  assert.deepEqual(allowanceFor(desk, "USDG", 50_000_000n), { needed: 200_000_000n, enough: true });
  assert.deepEqual(allowanceFor(desk, "USDG", 51_000_000n), { needed: 201_000_000n, enough: false });
  assert.equal(freeBalance(desk, "USDG"), 10_000_000n);
  assert.equal(freeBalance(desk, "USDC"), 0n);
  assert.equal(allowanceFor({ ...desk, coins: null }, "USDG", 1n).enough, false);
});
