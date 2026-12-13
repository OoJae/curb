import { test } from "node:test";
import assert from "node:assert/strict";
import { decide, PRINT_DELAY_S, PRINT_MARGIN_S, PRINT_WINDOW_S, REFRESH_LEAD_S, type View } from "./decide.ts";

const NOW = 1_796_600_000;
const base = (over: Partial<View> = {}): View => ({
  regime: 1,
  cap: 0n,
  nextTransitionAt: NOW + 3_600,
  head: { epoch: 2, open: false, lastShutAt: NOW - 600, lastObservedAt: NOW - 600 },
  nowS: NOW,
  ...over,
});

test("a stale clock (UNKNOWN) sends nothing, shut or open", () => {
  assert.deepEqual(decide(base({ regime: 0 })), { kind: "none", why: "clock-unknown" });
  assert.deepEqual(decide(base({ regime: 0, cap: 5n })), { kind: "none", why: "clock-unknown" });
});

test("shut while the pointer says open: witness the shut", () => {
  const a = decide(base({ head: { epoch: 2, open: true, lastShutAt: NOW - 90_000, lastObservedAt: NOW - 80_000 } }));
  assert.deepEqual(a, { kind: "observe", why: "witness-shut" });
});

test("shut and never witnessed shut (a wrapper the pointer has never seen): first shut", () => {
  const a = decide(base({ head: { epoch: 0, open: false, lastShutAt: 0, lastObservedAt: 0 } }));
  assert.deepEqual(a, { kind: "observe", why: "first-shut" });
});

test("shut, already witnessed, reopen far off: nothing", () => {
  assert.deepEqual(decide(base()), { kind: "none", why: "shut-witnessed" });
});

test("shut, reopen within the lead and the witness is older: refresh once", () => {
  const next = NOW + REFRESH_LEAD_S - 10;
  assert.deepEqual(decide(base({ nextTransitionAt: next })), { kind: "observe", why: "refresh-shut" });
  // After the refresh, lastShutAt is inside the lead window: no second refresh.
  const after = base({ nextTransitionAt: next, head: { epoch: 2, open: false, lastShutAt: NOW, lastObservedAt: NOW } });
  assert.deepEqual(decide(after), { kind: "none", why: "shut-witnessed" });
});

test("shut, nextTransitionAt already passed but the cap is still zero: one refresh, then quiet", () => {
  const next = NOW - 60;
  assert.deepEqual(decide(base({ nextTransitionAt: next })), { kind: "observe", why: "refresh-shut" });
  const after = base({ nextTransitionAt: next, head: { epoch: 2, open: false, lastShutAt: NOW, lastObservedAt: NOW } });
  assert.deepEqual(decide(after), { kind: "none", why: "shut-witnessed" });
});

test("shut with no known next transition: no refresh", () => {
  assert.deepEqual(decide(base({ nextTransitionAt: 0 })), { kind: "none", why: "shut-witnessed" });
});

test("open while the pointer says shut: witness the reopen", () => {
  assert.deepEqual(decide(base({ cap: 1_000n })), { kind: "observe", why: "witness-reopen" });
});

test("open, epoch unprinted: wait for PRINT_DELAY plus margin, print inside the window, give up after it", () => {
  const openedAt = NOW;
  const v = (nowS: number) =>
    base({ cap: 1_000n, nowS, head: { epoch: 3, open: true, lastShutAt: NOW - 100, lastObservedAt: NOW }, latest: { shutSeenAt: NOW - 100, openedAt, printedAt: 0 } });
  assert.deepEqual(decide(v(openedAt + PRINT_DELAY_S)), { kind: "none", why: "print-not-yet" });
  assert.deepEqual(decide(v(openedAt + PRINT_DELAY_S + PRINT_MARGIN_S)), { kind: "print", epoch: 3 });
  assert.deepEqual(decide(v(openedAt + PRINT_DELAY_S + PRINT_WINDOW_S)), { kind: "print", epoch: 3 });
  assert.deepEqual(decide(v(openedAt + PRINT_DELAY_S + PRINT_WINDOW_S + 1)), { kind: "none", why: "print-window-missed" });
});

test("open, latest epoch printed: nothing", () => {
  const a = decide(base({ cap: 1_000n, head: { epoch: 3, open: true, lastShutAt: NOW - 100, lastObservedAt: NOW }, latest: { shutSeenAt: NOW - 100, openedAt: NOW - 400, printedAt: NOW - 50 } }));
  assert.deepEqual(a, { kind: "none", why: "open" });
});

test("open with no epoch yet (the first open this pointer saw was not a reopen): nothing", () => {
  const a = decide(base({ cap: 1_000n, head: { epoch: 0, open: true, lastShutAt: 0, lastObservedAt: NOW } }));
  assert.deepEqual(a, { kind: "none", why: "open" });
});
