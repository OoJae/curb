/** node --test --experimental-strip-types web/src/data/check.test.ts */
import { test } from "node:test";
import assert from "node:assert/strict";
import { decodeFunctionData, encodeFunctionResult, encodeFunctionData, multicall3Abi } from "viem";
import {
  CHECK_ASSETS, MAX_OPEN_FEED_AGE_MS, checkCalls, decodeAggregate3, decodeCheck, encodeAggregate3, judge, onAmount, parseAmount, poolPrice,
  type RawCheck,
} from "./check.ts";

const Z = (iso: string) => new Date(iso).getTime();
const w = (n: bigint | number) => BigInt(n).toString(16).padStart(64, "0");

function raw(o: { regime?: number; cap?: bigint; observedAt?: number; halted?: boolean; token?: number | null; feed?: RawCheck["feed"]; now: number }): RawCheck {
  return {
    token: o.token === undefined ? 142.26 : o.token,
    feed: o.feed === undefined ? { price: 141.28, updatedAtMs: o.now - 60_000 } : o.feed,
    clock: { regime: o.regime ?? 1, cap: o.cap ?? 0n, nextTransitionAt: 0, observedAt: o.observedAt ?? o.now / 1000 - 60, multiplierNonce: 0, halted: o.halted ?? false },
    sharesPerToken: 1.0028,
  };
}

test("aggregate3 calldata is what viem encodes", () => {
  const calls = checkCalls();
  const viem = encodeFunctionData({
    abi: multicall3Abi, functionName: "aggregate3",
    args: [calls.map((c) => ({ target: c.to as `0x${string}`, allowFailure: true, callData: `0x${c.data.replace(/^0x/, "")}` as const }))],
  });
  assert.equal(encodeAggregate3(calls), viem.toLowerCase());
  assert.equal(decodeFunctionData({ abi: multicall3Abi, data: viem }).functionName, "aggregate3");
});

test("a failed call is null and the rest still decode", () => {
  const ok = (data: string) => ({ success: true, returnData: `0x${data}` as `0x${string}` });
  const results = [ok(w(79_604_664)), ok(w(Z("2026-12-27T12:15:00Z") / 1000))];
  CHECK_ASSETS.forEach((a, i) => {
    // sqrtPriceX96 for a price of $142.26 on either side of the pool
    const ratio = a.isToken0 ? 142.26e-12 : 1 / 142.26e-12;
    results.push(
      i === 1 ? { success: false, returnData: "0x" } : ok(w(BigInt(Math.round(Math.sqrt(ratio) * 2 ** 96))) + w(0)),
      i === 2 ? ok(w(1) + w(0) + w(0) + w(0) + w(1)) : ok(w(1) + w(14_128_230_901n) + w(0) + w(Z("2026-12-24T21:49:47Z") / 1000) + w(1)),
      i === 3 ? { success: false, returnData: "0x" } : ok(w(1) + w(0) + w(0) + w(Z("2026-12-27T12:11:00Z") / 1000) + w(0) + w(0)),
      ok(w(1_002_820_094_544_666_600n)),
    );
  });
  const hex = encodeFunctionResult({ abi: multicall3Abi, functionName: "aggregate3", result: results });
  assert.equal(decodeAggregate3(hex, 22).length, 22);
  const r = decodeCheck(hex);
  assert.equal(r.block, 79_604_664);
  assert.equal(r.blockMs, Z("2026-12-27T12:15:00Z"));
  assert.ok(Math.abs(r.bySymbol.wNVDAx!.token! - 142.26) < 1e-6);
  assert.ok(Math.abs(r.bySymbol.wQQQx!.token! - 142.26) < 1e-6);
  assert.equal(r.bySymbol.wNVDAx!.feed!.price, 141.28230901);
  assert.equal(r.bySymbol.wTSLAx!.token, null);
  assert.equal(r.bySymbol.wSPCXx!.feed, null);
  assert.equal(r.bySymbol.wSPYx!.clock, null);
  assert.throws(() => decodeAggregate3("0x", 22));
  assert.throws(() => decodeAggregate3(hex, 21));
  assert.throws(() => decodeAggregate3(hex.slice(0, -640), 22));
});

test("pool price: both sides, and an empty pool", () => {
  assert.equal(poolPrice(0n, true), null);
  assert.ok(Math.abs(poolPrice(2n ** 96n, true)! - 1e12) < 1);
});

test("Christmas closure: shut since Thursday, reopens Monday 01:00 UTC, old feed price is the last market price", () => {
  const now = Z("2026-12-27T12:15:00Z");
  const v = judge(raw({ now, feed: { price: 141.28, updatedAtMs: Z("2026-12-24T21:49:47Z") } }), now);
  assert.deepEqual(v.market, { state: "shut", sinceMs: Z("2026-12-24T17:55:00Z"), reopenMs: Z("2026-12-28T01:00:00Z"), overdue: false, halted: false });
  assert.equal(v.last, 141.28);
  assert.ok(Math.abs(v.gapPct! - (142.26 / 141.28 - 1) * 100) < 1e-9);
  assert.deepEqual(v.problems, []);
});

test("open: main session on Monday runs to New Year's Eve, past the five-minute pauses", () => {
  const now = Z("2026-12-28T15:00:00Z");
  const v = judge(raw({ now, regime: 4, cap: 100_000n }), now);
  assert.deepEqual(v.market, { state: "open", session: "regular", untilMs: Z("2027-01-01T00:55:00Z") });
  assert.ok(v.gapPct !== null);
  assert.equal(judge(raw({ now, regime: 3, cap: 1n }), now).market.state, "open");
  assert.equal((judge(raw({ now, regime: 2, cap: 1n }), now).market as { session: string }).session, "overnight");
});

test("just reopened, feed not updated yet: the old price is withheld", () => {
  const now = Z("2026-12-28T01:01:00Z");
  const v = judge(raw({ now, regime: 2, cap: 1n, feed: { price: 141.28, updatedAtMs: Z("2026-12-24T21:49:47Z") } }), now);
  assert.equal(v.market.state, "open");
  assert.equal(v.last, null);
  assert.equal(v.gapPct, null);
  assert.deepEqual(v.problems, ["feed-stale"]);
  const edge = judge(raw({ now, regime: 2, cap: 1n, feed: { price: 1, updatedAtMs: now - MAX_OPEN_FEED_AGE_MS } }), now);
  assert.equal(edge.last, 1);
});

test("the timetable has reopened but MarketClock has not said so yet", () => {
  const now = Z("2026-12-28T01:03:00Z");
  assert.deepEqual(judge(raw({ now }), now).market, {
    state: "shut", sinceMs: Z("2026-12-24T17:55:00Z"), reopenMs: Z("2026-12-28T01:00:00Z"), overdue: true, halted: false,
  });
  // an hour later it is a shut the timetable does not explain
  const later = Z("2026-12-28T02:00:00Z");
  assert.deepEqual(judge(raw({ now: later }), later).market, { state: "shut", sinceMs: null, reopenMs: null, overdue: false, halted: false });
});

test("halted, stale and unread clocks", () => {
  const now = Z("2026-12-28T15:00:00Z");
  assert.deepEqual(judge(raw({ now, regime: 4, cap: 100n, halted: true }), now).market, { state: "shut", sinceMs: null, reopenMs: null, overdue: false, halted: true });
  const stale = judge(raw({ now, regime: 4, cap: 100n, observedAt: now / 1000 - 1801 }), now);
  assert.equal(stale.market.state, "unknown");
  assert.deepEqual(stale.problems, ["clock-stale"]);
  assert.deepEqual(judge({ ...raw({ now }), clock: null }, now).problems, ["clock-unread"]);
  assert.equal(judge(raw({ now, regime: 4, cap: 0n }), now).market.state, "shut");
});

test("unread prices give no gap", () => {
  const now = Z("2026-12-27T12:15:00Z");
  assert.equal(judge(raw({ now, token: null }), now).gapPct, null);
  assert.deepEqual(judge(raw({ now, token: null, feed: null }), now).problems, ["token-unread", "feed-unread"]);
});

test("the dollar difference on an amount", () => {
  const r = onAmount(1000, 142.966, 133.99);
  assert.ok(Math.abs(r.tokens - 6.99467) < 1e-4);
  assert.ok(Math.abs(r.worth - 937.2158) < 1e-3);
  assert.ok(Math.abs(r.diff + 62.7842) < 1e-3);
});

test("amounts", () => {
  assert.equal(parseAmount("1,000"), 1000);
  assert.equal(parseAmount(" $2,500.50 "), 2500.5);
  assert.equal(parseAmount("2500"), 2500);
  assert.equal(parseAmount("25."), 25);
  for (const bad of ["", "0", "-5", "1,00", "abc", "1e6", "10000001", "1.234", "$"]) assert.equal(parseAmount(bad), null, bad);
});
