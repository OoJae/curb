/**
 * Which orders to try, and when. Pure: no clock, no network.
 *
 * The contract decides whether an order may fill (ReopenOrders.check, then the price inside `fill`). This service only
 * has to ask often enough, send when a simulated fill succeeds, and never burn its gas on something that keeps failing.
 */

/** ReopenOrders.Verdict, in order. */
export const VERDICTS = ["READY", "NOT_OPEN", "EXPIRED", "CLOCK_NOT_WATCHING", "MARKET_SHUT", "NOT_REGULAR_SESSION", "CORPORATE_ACTION", "FEED_STALE", "PRICE_PUSHED_UP", "NOT_FUNDED"] as const;
export type Verdict = (typeof VERDICTS)[number];

export interface Tracked {
  id: number;
  /** Not tried again before this. */
  backoffUntilMs: number;
  /** Simulated or sent fills that failed in a row. */
  misses: number;
  verdict?: Verdict;
  why?: string;
}

/** An order that can never fill again. An order that ran out can't come back, so it is dropped for good. */
export const isOver = (v: Verdict) => v === "NOT_OPEN" || v === "EXPIRED";

/** The orders to simulate now: ready, not backing off, those that failed least first, oldest first among equals. */
export function due(orders: Iterable<Tracked>, nowMs: number, max: number): Tracked[] {
  return [...orders]
    .filter((o) => o.verdict === "READY" && o.backoffUntilMs <= nowMs)
    .sort((a, b) => a.misses - b.misses || a.id - b.id)
    .slice(0, max);
}

export const RETRY_MS = 15_000;
export const MAX_RETRY_MS = 10 * 60_000;

/** The RPC failed, not the order. Node's fetch says these in different words for a timeout, a reset and a bad reply. */
const NETWORK = /\b(timeout|timed out|aborted|fetch failed|network|socket|ECONN\w*|HTTP [45]\d\d|not valid JSON|rate limit|too many requests)\b/i;

/**
 * After a miss. The price not being right yet is ordinary, and a slow RPC is not the order's fault: both are
 * asked again soon. Any other failure doubles the wait, so an order built to fail costs almost nothing.
 */
export function afterMiss(o: Tracked, why: string, nowMs: number): void {
  o.why = why;
  if (/^(TooDear|TooCheap|MovedThePool|CannotFill)\b/.test(why) || NETWORK.test(why)) {
    o.misses = 0;
    o.backoffUntilMs = nowMs + RETRY_MS;
    return;
  }
  o.misses += 1;
  o.backoffUntilMs = nowMs + Math.min(MAX_RETRY_MS, RETRY_MS * 2 ** Math.min(o.misses, 10));
}

/** Sends in the last hour, capped. A bug or someone's trick can cost at most this many transactions an hour. */
export class SendBudget {
  readonly #at: number[] = [];
  readonly perHour: number;
  constructor(perHour: number) {
    this.perHour = perHour;
  }
  left(nowMs: number): number {
    while (this.#at.length && this.#at[0]! <= nowMs - 3_600_000) this.#at.shift();
    return this.perHour - this.#at.length;
  }
  spend(nowMs: number): void {
    this.#at.push(nowMs);
  }
}
