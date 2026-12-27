/**
 * Curb Check: one token's price against its last market price, read in the visitor's browser.
 *
 * One Multicall3 eth_call returns all five stocks at the same block: the pool's slot0 (the token's price now), the
 * Chainlink feed Morpho's oracle reads (the last market price and when it last moved), MarketClock.stateOf (open or
 * shut) and the wrapper's convertToAssets(1e18) (shares per token). MarketClock says open or shut; schedule.ts says
 * when that changes. Pool, feed and price maths match morpho-liquidation-records' export_xlayer_gaps.py.
 *
 * `judge` is pure: it turns one raw reading into what the page may say, and withholds any number it cannot stand
 * behind (a failed read, a stale clock, a feed that has not moved while the market is open).
 */
import { MARKET_CLOCK, MULTICALL3, assetBySymbol } from "./addresses.ts";
import { MAX_ATTESTATION_AGE_MS, regimeName } from "./regime.ts";
import { batchCalls, decodeStateOf, stateOfCalldata, type RawState } from "./rpc-lite.ts";
import { DAY, MINUTE, NASDAQ, closureAt, closureWindows } from "./schedule.ts";
import type { Address } from "./types.ts";

export interface CheckAsset {
  /** ?stock= value and radio value. */
  id: string;
  name: string;
  symbol: string;
  wrapper: Address;
  /** The deepest direct stablecoin pool for the token (Uniswap v3 layout, 0.05% fee). */
  pool: Address;
  /** Chainlink "<symbol>-USD (Calculated)", 8 decimals: the price of one wrapped token. */
  feed: Address;
  /** The token is token0 of the pool. Every token has 18 decimals and every quote coin 6. */
  isToken0: boolean;
  quote: "USDG" | "USDC";
}

function asset(id: string, name: string, symbol: string, pool: Address, feed: Address, isToken0: boolean, quote: "USDG" | "USDC"): CheckAsset {
  return { id, name, symbol, wrapper: assetBySymbol(symbol)!.wrapper, pool, feed, isToken0, quote };
}

/** Pool sides, decimals and feed names read from the chain on 27 Dec 2026. */
export const CHECK_ASSETS: readonly CheckAsset[] = [
  asset("nvidia", "Nvidia", "wNVDAx", "0x2a2B11730C2b6d99a58034A869dd810D7300a7b2", "0x761FE3B4C1043862bB0c53F5fAAe19F159F6b303", false, "USDG"),
  asset("tesla", "Tesla", "wTSLAx", "0x6a58944eed3d2074e137eb4e94b302fe4af247a6", "0xf35fE36ad2A24e8197A048135b3d1787b5665AB9", false, "USDC"),
  asset("spacex", "SpaceX", "wSPCXx", "0x535aabfaf9a6fbc1a04317b98885706dc6bf1650", "0x54494E6Fb9eF83C18df10326cDb5b046E3D54Bd0", false, "USDG"),
  asset("sp500", "S&P 500", "wSPYx", "0x07c40850d14064d20eb0afdef9574675392f2c11", "0xFf1Ad069D1500970e5f0e5375b011C24EA819950", false, "USDG"),
  asset("nasdaq100", "Nasdaq 100", "wQQQx", "0x2bd90724ffc80ba22ec7af8cfd2b4b51ff395b04", "0x70149e006a03dF3739B8C37E4d80145Dea4c09F6", true, "USDC"),
];

const TOKEN_MINUS_QUOTE_DECIMALS = 12;
const FEED_DECIMALS = 8;

/** A block further than this from the visitor's clock is not shown: either the node or the clock is wrong. */
export const MAX_BLOCK_SKEW_MS = 5 * MINUTE;
/**
 * While the market is open the feeds move all day: the longest gap in 10,400 open-market readings (20 Nov to 26 Dec
 * 2026) was 2 h 58 m, on wSPYx. Past four hours there is no current market price to compare with.
 */
export const MAX_OPEN_FEED_AGE_MS = 4 * 60 * MINUTE;
/** The attestor writes every five minutes, so MarketClock can trail the timetable by a few. */
const CLOCK_LAG_MS = 15 * MINUTE;

// ---------------------------------------------------------------------------------------------
// one multicall
// ---------------------------------------------------------------------------------------------

const SEL = {
  aggregate3: "82ad56cb",
  blockNumber: "42cbb15c", // Multicall3.getBlockNumber()
  timestamp: "0f28c97d", // Multicall3.getCurrentBlockTimestamp()
  slot0: "3850c7bd",
  latestRoundData: "feaf968c",
  convertToAssets: "07a2d13a",
} as const;

const word = (n: bigint | number) => BigInt(n).toString(16).padStart(64, "0");
const strip = (hex: string) => hex.replace(/^0x/, "").toLowerCase();

/** Multicall3.aggregate3 calldata with allowFailure on every call. */
export function encodeAggregate3(calls: { to: string; data: string }[]): string {
  const tails = calls.map(({ to, data }) => {
    const d = strip(data);
    return strip(to).padStart(64, "0") + word(1) + word(0x60) + word(d.length / 2) + d.padEnd(Math.ceil(d.length / 64) * 64, "0");
  });
  let offset = 32 * calls.length;
  let heads = "";
  for (const t of tails) {
    heads += word(offset);
    offset += t.length / 2;
  }
  return `0x${SEL.aggregate3}${word(32)}${word(calls.length)}${heads}${tails.join("")}`;
}

/** aggregate3's (bool success, bytes data)[]; a failed or empty call is null. Throws on a malformed answer. */
export function decodeAggregate3(hex: string, count: number): (string | null)[] {
  const h = strip(hex);
  const at = (byte: number) => {
    const w = h.slice(byte * 2, byte * 2 + 64);
    if (w.length !== 64) throw new Error("multicall: answer is too short");
    return Number(BigInt("0x" + w));
  };
  const list = at(0);
  if (at(list) !== count) throw new Error(`multicall: expected ${count} results, got ${at(list)}`);
  const base = list + 32;
  return Array.from({ length: count }, (_, i) => {
    const item = base + at(base + 32 * i);
    const bytes = item + at(item + 32);
    const len = at(bytes);
    const data = h.slice((bytes + 32) * 2, (bytes + 32 + len) * 2);
    if (data.length !== len * 2) throw new Error("multicall: answer is too short");
    return at(item) === 1 && len > 0 ? data : null;
  });
}

const wordAt = (data: string, i: number) => BigInt("0x" + data.slice(i * 64, (i + 1) * 64));

/** Dollars per token from the pool's sqrtPriceX96 (the quote coin counted as one dollar). */
export function poolPrice(sqrtPriceX96: bigint, isToken0: boolean): number | null {
  if (sqrtPriceX96 <= 0n) return null;
  const ratio = (Number(sqrtPriceX96) / 2 ** 96) ** 2;
  return (isToken0 ? ratio : 1 / ratio) * 10 ** TOKEN_MINUS_QUOTE_DECIMALS;
}

export interface RawCheck {
  /** Pool spot in dollars; null when the read failed. */
  token: number | null;
  /** The feed's answer and when it was last updated; null when the read failed. */
  feed: { price: number; updatedAtMs: number } | null;
  clock: Omit<RawState, "block"> | null;
  /** Shares one token stands for (dividends are added to the token). */
  sharesPerToken: number | null;
}

export interface CheckReading {
  block: number;
  blockMs: number;
  bySymbol: Record<string, RawCheck>;
}

const CALLS_PER_ASSET = 4;

export function checkCalls(): { to: string; data: string }[] {
  return [
    { to: MULTICALL3, data: SEL.blockNumber },
    { to: MULTICALL3, data: SEL.timestamp },
    ...CHECK_ASSETS.flatMap((a) => [
      { to: a.pool, data: SEL.slot0 },
      { to: a.feed, data: SEL.latestRoundData },
      { to: MARKET_CLOCK, data: stateOfCalldata(a.wrapper) },
      { to: a.wrapper, data: SEL.convertToAssets + word(10n ** 18n) },
    ]),
  ];
}

function attempt<T>(data: string | null, read: (d: string) => T | null): T | null {
  if (data === null) return null;
  try {
    return read(data);
  } catch {
    return null;
  }
}

export function decodeCheck(hex: string): CheckReading {
  const [number, stamp, ...rest] = decodeAggregate3(hex, 2 + CALLS_PER_ASSET * CHECK_ASSETS.length);
  if (!number || !stamp) throw new Error("multicall: no block number or timestamp");
  const bySymbol: Record<string, RawCheck> = {};
  CHECK_ASSETS.forEach((a, i) => {
    const [slot0, round, state, shares] = rest.slice(i * CALLS_PER_ASSET, (i + 1) * CALLS_PER_ASSET) as (string | null)[];
    bySymbol[a.symbol] = {
      token: attempt(slot0!, (d) => poolPrice(wordAt(d, 0), a.isToken0)),
      feed: attempt(round!, (d) => {
        const answer = wordAt(d, 1);
        const updated = Number(wordAt(d, 3));
        // A negative int256 has its top bit set; zero or unset times mean the round never completed.
        if (answer <= 0n || answer >> 255n || updated === 0) return null;
        return { price: Number(answer) / 10 ** FEED_DECIMALS, updatedAtMs: updated * 1000 };
      }),
      clock: attempt(state!, decodeStateOf),
      sharesPerToken: attempt(shares!, (d) => Number(wordAt(d, 0)) / 1e18 || null),
    };
  });
  return { block: Number(wordAt(number, 0)), blockMs: Number(wordAt(stamp, 0)) * 1000, bySymbol };
}

/** Every stock at one block. Throws when no RPC answers. */
export async function readCheck(signal?: AbortSignal): Promise<CheckReading> {
  const [, hex] = await batchCalls([{ to: MULTICALL3, data: encodeAggregate3(checkCalls()) }], signal);
  return decodeCheck(hex!);
}

// ---------------------------------------------------------------------------------------------
// what the page may say
// ---------------------------------------------------------------------------------------------

export type CheckMarket =
  | {
      state: "shut";
      /** When this closure began, by the timetable; null when the shut is not on it. */
      sinceMs: number | null;
      /** When it is due to reopen; null when no time is published. */
      reopenMs: number | null;
      /** The timetable's reopening has just passed and MarketClock has not confirmed it yet. */
      overdue: boolean;
      halted: boolean;
    }
  | {
      state: "open";
      session: "regular" | "extended" | "overnight";
      /** The next closure longer than the five-minute pause between sessions. */
      untilMs: number | null;
    }
  | { state: "unknown" };

export type CheckProblem = "token-unread" | "feed-unread" | "feed-stale" | "clock-unread" | "clock-stale";

export interface CheckView {
  market: CheckMarket;
  token: number | null;
  /** Withheld (null) when unread, or when the market is open and the feed has stopped. */
  last: number | null;
  lastAtMs: number | null;
  /** Token against last market price, in percent; null unless both are shown. */
  gapPct: number | null;
  sharesPerToken: number | null;
  problems: CheckProblem[];
}

function openUntil(nowMs: number): number | null {
  for (const days of [6, 14]) {
    const w = closureWindows(nowMs, nowMs + days * DAY, NASDAQ).find((x) => x.kind !== "handover" && x.startMs! > nowMs);
    if (w) return w.startMs;
  }
  return null;
}

function marketOf(raw: RawCheck, nowMs: number, problems: CheckProblem[]): CheckMarket {
  const c = raw.clock;
  if (!c) {
    problems.push("clock-unread");
    return { state: "unknown" };
  }
  const regime = regimeName(c.regime);
  if (regime === "UNKNOWN" || c.observedAt === 0 || nowMs - c.observedAt * 1000 > MAX_ATTESTATION_AGE_MS) {
    problems.push("clock-stale");
    return { state: "unknown" };
  }
  if (regime !== "CLOSED" && c.cap > 0n && !c.halted) {
    const session = regime === "MARKET" ? "regular" : regime === "EXTENDED" ? "extended" : "overnight";
    return { state: "open", session, untilMs: openUntil(nowMs) };
  }
  if (c.halted) return { state: "shut", sinceMs: null, reopenMs: null, overdue: false, halted: true };
  const now = closureAt(nowMs, NASDAQ);
  if (now) return { state: "shut", sinceMs: now.startMs, reopenMs: now.endMs, overdue: false, halted: false };
  const before = closureAt(nowMs - CLOCK_LAG_MS, NASDAQ);
  const overdue = !!before && before.endMs !== null && before.endMs <= nowMs;
  return { state: "shut", sinceMs: overdue ? before.startMs : null, reopenMs: overdue ? before.endMs : null, overdue, halted: false };
}

/** `nowMs` is the block's own time, so a wrong clock on the visitor's device cannot change the answer. */
export function judge(raw: RawCheck, nowMs: number): CheckView {
  const problems: CheckProblem[] = [];
  const market = marketOf(raw, nowMs, problems);
  if (raw.token === null) problems.push("token-unread");
  let last: number | null = null;
  if (!raw.feed) problems.push("feed-unread");
  else if (market.state === "open" && nowMs - raw.feed.updatedAtMs > MAX_OPEN_FEED_AGE_MS) problems.push("feed-stale");
  else last = raw.feed.price;
  return {
    market,
    token: raw.token,
    last,
    lastAtMs: raw.feed?.updatedAtMs ?? null,
    gapPct: raw.token !== null && last !== null ? (raw.token / last - 1) * 100 : null,
    sharesPerToken: raw.sharesPerToken,
    problems,
  };
}

/** What `amount` dollars of the token would be worth at the last market price (before fees and price impact). */
export function onAmount(amount: number, token: number, last: number): { tokens: number; worth: number; diff: number } {
  const tokens = amount / token;
  const worth = tokens * last;
  return { tokens, worth, diff: worth - amount };
}

/** "1,000", "$1,000.50", "2500" → dollars; null for anything else, zero, or more than ten million. */
export function parseAmount(text: string): number | null {
  const t = text.trim().replace(/^\$\s*/, "");
  if (!/^(\d{1,3}(,\d{3})+|\d+)(\.\d{0,2})?$/.test(t)) return null;
  const n = Number(t.replace(/,/g, ""));
  return n > 0 && n <= 10_000_000 ? n : null;
}
