/**
 * What an alert is, how a person asks for one, and when it fires. Pure: no clock, no network, no storage.
 *
 * Two kinds, each for one stock:
 *   gap     the token is at least `bps` away from the last market price, above or below. It fires once, then stays
 *           quiet until the gap has shrunk to half of that, so a price hovering at the line sends one message.
 *   reopen  the stock's market has opened again after a closure longer than the five-minute pauses between sessions.
 *
 * People arrive from curb.markets/check through a link like t.me/<bot>?start=nvidia_g200, so the alert travels in
 * the link and the site needs no account, no form and no server.
 */
import { CHECK_ASSETS, type CheckAsset, type CheckView } from "./shared/check.ts";

export type Ask = { kind: "gap"; stock: string; bps: number } | { kind: "reopen"; stock: string };

/** 0.5% to 20%. Below that the pool's ordinary noise would fire it; above it nothing on record would. */
export const MIN_GAP_BPS = 50;
export const MAX_GAP_BPS = 2000;

export const assetById = (id: string): CheckAsset | undefined => CHECK_ASSETS.find((a) => a.id === id);

/** "nvidia_g200" or "nvidia_r", as the site writes it. Null for anything else: the link is public and editable. */
export function parsePayload(payload: string): Ask | null {
  const m = /^([a-z0-9]{1,20})_(?:g(\d{2,4})|(r))$/.exec(payload);
  if (!m || !assetById(m[1]!)) return null;
  if (m[3]) return { kind: "reopen", stock: m[1]! };
  const bps = Number(m[2]);
  return bps >= MIN_GAP_BPS && bps <= MAX_GAP_BPS ? { kind: "gap", stock: m[1]!, bps } : null;
}

export type Command = { name: "start"; ask: Ask | null; bad: boolean } | { name: "list" } | { name: "stop" } | { name: "other" };

/** A message someone sent the bot. "/start@curb_bot nvidia_r" and "/start nvidia_r" are the same command. */
export function parseCommand(text: string): Command {
  const m = /^\/([a-z]+)(?:@\w+)?(?:\s+(\S+))?\s*$/i.exec(text.trim());
  switch (m?.[1]?.toLowerCase()) {
    case "start": {
      const ask = m![2] ? parsePayload(m![2]) : null;
      return { name: "start", ask, bad: !!m![2] && !ask };
    }
    case "alerts":
      return { name: "list" };
    case "stop":
      return { name: "stop" };
    default:
      return { name: "other" };
  }
}

// ── gap ────────────────────────────────────────────────────────────────────────────────────────

/** A gap must be there on this many readings in a row (one a minute) before anyone is told. */
export const CONFIRM_READINGS = 2;

export interface GapState {
  /** Ready to fire. False after firing, until the gap falls to half the line. */
  armed: boolean;
  /** Readings in a row at or past the line. */
  over: number;
}

/** The next state and whether to send now. A reading with no gap (a failed or stale read) changes nothing. */
export function stepGap(s: GapState, bps: number, gapPct: number | null): { state: GapState; fire: boolean } {
  if (gapPct === null) return { state: s, fire: false };
  const gap = Math.abs(gapPct) * 100;
  if (!s.armed) return { state: gap <= bps / 2 ? { armed: true, over: 0 } : s, fire: false };
  if (gap < bps) return { state: { armed: true, over: 0 }, fire: false };
  const over = s.over + 1;
  return over >= CONFIRM_READINGS ? { state: { armed: false, over: 0 }, fire: true } : { state: { armed: true, over }, fire: false };
}

// ── reopen ─────────────────────────────────────────────────────────────────────────────────────

/** Shorter closures are the pauses between sessions, five minutes every weekday. Nobody wants those. */
export const MIN_CLOSURE_MS = 12 * 60_000;
/** After this the news is old: say nothing. Covers a bot that was down over the reopen. */
export const REOPEN_NEWS_MS = 60 * 60_000;
/** Wait this long for the price feed's first update, so the message can say where the price is. */
export const FEED_WAIT_MS = 10 * 60_000;

/** One stock's market as this service has seen it. All null: open, nothing pending. */
export interface MarketState {
  /** Block time of the first shut reading of the current closure. */
  shutSinceMs: number | null;
  /** Block time of the first open reading after a real closure; the reopen message is due. */
  openedAtMs: number | null;
}

/** The next state and whether this reading announces a reopen. An unknown market changes nothing. */
export function stepMarket(s: MarketState, view: CheckView, nowMs: number): { state: MarketState; reopened: boolean } {
  if (view.market.state === "unknown") return { state: s, reopened: false };
  if (view.market.state === "shut") return { state: { shutSinceMs: s.shutSinceMs ?? nowMs, openedAtMs: null }, reopened: false };
  let { openedAtMs } = s;
  if (s.shutSinceMs !== null) openedAtMs = nowMs - s.shutSinceMs >= MIN_CLOSURE_MS ? nowMs : null;
  if (openedAtMs === null) return { state: { shutSinceMs: null, openedAtMs: null }, reopened: false };
  if (nowMs - openedAtMs > REOPEN_NEWS_MS) return { state: { shutSinceMs: null, openedAtMs: null }, reopened: false };
  // A feed update a little before the first open reading counts: the clock is read once a minute.
  const priced = view.gapPct !== null && view.lastAtMs !== null && view.lastAtMs >= openedAtMs - 5 * 60_000;
  if (!priced && nowMs - openedAtMs < FEED_WAIT_MS) return { state: { shutSinceMs: null, openedAtMs }, reopened: false };
  return { state: { shutSinceMs: null, openedAtMs: null }, reopened: true };
}
