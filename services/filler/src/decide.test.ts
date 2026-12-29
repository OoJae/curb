import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { MAX_RETRY_MS, RETRY_MS, SendBudget, VERDICTS, afterMiss, due, isOver, type Tracked } from "./decide.ts";

const o = (id: number, x: Partial<Tracked> = {}): Tracked => ({ id, backoffUntilMs: 0, misses: 0, verdict: "READY", ...x });

test("the verdicts are the contract's, in its order", () => {
  const sol = readFileSync(new URL("../../../src/ReopenOrders.sol", import.meta.url), "utf8");
  const body = /enum Verdict \{([\s\S]*?)\}/.exec(sol)![1]!;
  assert.deepEqual(body.replace(/\/\/.*$/gm, "").split(",").map((s) => s.trim()).filter(Boolean), [...VERDICTS]);
});

test("the sending code is the pointer's, byte for byte", () => {
  for (const f of ["tx/keys.ts", "tx/sender.ts", "rpc.ts"]) {
    assert.equal(readFileSync(new URL(`./${f}`, import.meta.url), "utf8"), readFileSync(new URL(`../../pointer/src/${f}`, import.meta.url), "utf8"), f);
  }
});

test("only ready orders that aren't waiting, least trouble first, then oldest", () => {
  const list = [o(5), o(1, { misses: 2 }), o(2, { backoffUntilMs: 101 }), o(3, { verdict: "MARKET_SHUT" }), o(4), o(6, { verdict: undefined })];
  assert.deepEqual(due(list, 100, 10).map((x) => x.id), [4, 5, 1]);
  assert.deepEqual(due(list, 101, 2).map((x) => x.id), [2, 4]);
});

test("a price outside the limit is asked again soon, however often it happens", () => {
  const x = o(1);
  for (let i = 0; i < 50; i++) afterMiss(x, "TooDear(1, 2)", 1000);
  assert.equal(x.backoffUntilMs, 1000 + RETRY_MS);
  assert.equal(x.misses, 0);
});

test("a slow or broken RPC does not count against the order", () => {
  for (const why of ["The operation was aborted due to timeout", "fetch failed", "HTTP 429", "read ECONNRESET", "Unexpected token '<', \"<html>\" is not valid JSON"]) {
    const x = o(1);
    for (let i = 0; i < 5; i++) afterMiss(x, why, 1000);
    assert.deepEqual([x.misses, x.backoffUntilMs], [0, 1000 + RETRY_MS], why);
  }
});

test("any other failure waits longer each time, up to ten minutes, and goes behind the rest", () => {
  const x = o(1);
  const waits = Array.from({ length: 12 }, () => (afterMiss(x, "reverted on chain", 0), x.backoffUntilMs));
  assert.deepEqual(waits.slice(0, 3), [2 * RETRY_MS, 4 * RETRY_MS, 8 * RETRY_MS]);
  assert.equal(waits.at(-1), MAX_RETRY_MS);
  assert.deepEqual(due([x, o(2)], MAX_RETRY_MS, 1).map((y) => y.id), [2]);
});

test("orders that ran out, filled or were cancelled are dropped; waiting ones are kept", () => {
  assert.deepEqual(VERDICTS.filter(isOver), ["NOT_OPEN", "EXPIRED"]);
});

test("sends are capped per hour", () => {
  const b = new SendBudget(2);
  b.spend(0);
  b.spend(1000);
  assert.equal(b.left(2000), 0);
  assert.equal(b.left(3_600_000), 1);
  assert.equal(b.left(3_601_000), 2);
});
