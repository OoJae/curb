import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { MIN_CLOSURE_MS, REOPEN_NEWS_MS, FEED_WAIT_MS, parseCommand, parsePayload, stepGap, stepMarket, type GapState, type MarketState } from "./alerts.ts";
import type { CheckMarket, CheckView } from "./shared/check.ts";

const MIN = 60_000;

test("a link names a stock and an alert, or nothing", () => {
  assert.deepEqual(parsePayload("nvidia_g200"), { kind: "gap", stock: "nvidia", bps: 200 });
  assert.deepEqual(parsePayload("nasdaq100_r"), { kind: "reopen", stock: "nasdaq100" });
  for (const bad of ["", "nvidia", "nvidia_g", "nvidia_g49", "nvidia_g2001", "nvidia_g99999", "apple_r", "nvidia_x", "NVIDIA_r", "nvidia_r ", "nvidia_g200_r", "__proto___r", "constructor_r"]) {
    assert.equal(parsePayload(bad), null, bad);
  }
});

test("commands", () => {
  assert.deepEqual(parseCommand("/start nvidia_r"), { name: "start", ask: { kind: "reopen", stock: "nvidia" }, bad: false });
  assert.deepEqual(parseCommand("/start@curb_bot nvidia_r"), { name: "start", ask: { kind: "reopen", stock: "nvidia" }, bad: false });
  assert.deepEqual(parseCommand("/start"), { name: "start", ask: null, bad: false });
  assert.deepEqual(parseCommand("/start junk"), { name: "start", ask: null, bad: true });
  assert.equal(parseCommand("/ALERTS").name, "list");
  assert.equal(parseCommand(" /stop ").name, "stop");
  assert.equal(parseCommand("stop").name, "other");
  assert.equal(parseCommand("/stopnow").name, "other");
});

/** Feed a run of gaps to one 2% alert and list where it fired. */
function run(gaps: (number | null)[], s: GapState = { armed: true, over: 0 }): number[] {
  const at: number[] = [];
  gaps.forEach((g, i) => {
    const r = stepGap(s, 200, g);
    s = r.state;
    if (r.fire) at.push(i);
  });
  return at;
}

test("a gap alert fires once per excursion, after two readings, above or below", () => {
  assert.deepEqual(run([0.1, 2.1, 2.2, 2.3, 2.4]), [2]);
  assert.deepEqual(run([-0.1, -2.1, -2.2, -2.3]), [2]);
  assert.deepEqual(run([2, 2]), [1], "exactly the line counts");
  assert.deepEqual(run([2.1, 0.3, 2.1, 0.3]), [], "one-reading spikes do not");
  assert.deepEqual(run([2.1, 2.1, 1.9, 2.1, 2.1, 1.2, 2.1, 2.1]), [1], "hovering at the line sends one");
  assert.deepEqual(run([2.1, 2.1, 1.0, 2.1, 2.1]), [1, 4], "and it re-arms at half the line");
  assert.deepEqual(run([2.1, null, 2.1]), [2], "a failed read neither fires nor resets");
  assert.deepEqual(run([null, null, null]), []);
  assert.deepEqual(run([3, 3, 3], { armed: false, over: 0 }), [], "set while already past the line: waits");
});

const SHUT: CheckMarket = { state: "shut", sinceMs: null, reopenMs: null, overdue: false, halted: false };
const OPEN: CheckMarket = { state: "open", session: "overnight", untilMs: null };
const view = (market: CheckMarket, lastAtMs: number | null, gapPct: number | null = 0.4): CheckView => ({ market, token: 143, last: gapPct === null ? null : 142.4, lastAtMs, gapPct, sharesPerToken: 1, problems: [] });

/** Readings once a minute; `f(minute)` gives the view. Returns the minutes that announced a reopen. */
function market(minutes: number, f: (m: number, t: number) => CheckView, s: MarketState = { shutSinceMs: null, openedAtMs: null }, skip: (m: number) => boolean = () => false): number[] {
  const at: number[] = [];
  for (let m = 0; m <= minutes; m++) {
    if (skip(m)) continue;
    const t = 1_800_000_000_000 + m * MIN;
    const r = stepMarket(s, f(m, t), t);
    s = r.state;
    if (r.reopened) at.push(m);
  }
  return at;
}

test("a reopen is announced once, when the price feed has moved again", () => {
  assert.deepEqual(market(200, (m, t) => (m < 100 ? view(SHUT, t - 40 * 60 * MIN) : view(OPEN, m < 102 ? t - 40 * 60 * MIN : t))), [102]);
  assert.deepEqual(market(200, (m, t) => (m < 100 ? view(SHUT, 1) : view(OPEN, 1))), [100 + FEED_WAIT_MS / MIN], "a silent feed delays it, not for ever");
});

test("the pauses between sessions are not reopenings", () => {
  const pause = MIN_CLOSURE_MS / MIN - 1;
  assert.deepEqual(market(60, (m, t) => view(m >= 10 && m < 10 + pause ? SHUT : OPEN, t)), []);
});

test("an unreadable clock is neither shut nor open", () => {
  assert.deepEqual(market(120, (m, t) => (m < 60 ? view(OPEN, t) : m < 90 ? view({ state: "unknown" }, t) : view(OPEN, t))), []);
  assert.deepEqual(market(120, (m, t) => (m < 60 ? view(SHUT, 1) : m < 65 ? view({ state: "unknown" }, t) : view(OPEN, t))), [65]);
});

test("a flicker back to shut cancels a reopen that has not been announced", () => {
  assert.deepEqual(market(120, (m, t) => view(m < 60 || (m >= 62 && m < 80) ? SHUT : OPEN, m < 81 ? 1 : t)), [81]);
});

test("a service that was down over the reopen says nothing about it hours later", () => {
  const late = 60 + REOPEN_NEWS_MS / MIN;
  // The first open reading is what counts as the reopening, so this checks a pending announcement that went stale.
  assert.deepEqual(market(400, (m) => (m < 60 ? view(SHUT, 1) : view(OPEN, 1, null)), undefined, (m) => m > 61 && m <= late + 2), []);
});

test("src/shared is the site's own code", () => {
  const web = new URL("../../../web/src/data/", import.meta.url);
  if (!existsSync(web)) return; // inside the container there is no site to compare with
  for (const f of ["check", "addresses", "regime", "rpc-lite", "ratelimit", "schedule", "types"]) {
    assert.equal(readFileSync(new URL(`./shared/${f}.ts`, import.meta.url), "utf8"), readFileSync(new URL(`${f}.ts`, web), "utf8"), `${f}.ts differs: npm run sync`);
  }
});
