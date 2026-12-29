/**
 * What a trade of a given size really gets, for /check: Uniswap's own quoter, asked for the chosen stock and amount.
 *
 * The pool price on the page is the price of the next tiny trade. QuoterV2 runs the actual swap in an eth_call and
 * rolls it back, so its answer already includes the pool's fee and the price the order itself moves. No viem here:
 * /check reads the chain with rpc-lite.ts, and this uses the same Multicall3 encoding.
 */
import { CHAIN_SLUG, MULTICALL3, QUOTER_V2, UNISWAP_SWAP, USDC, USDG } from "./addresses.ts";
import { decodeAggregate3, encodeAggregate3, type CheckAsset } from "./check.ts";
import { batchCalls } from "./rpc-lite.ts";
import type { Address } from "./types.ts";

/** quoteExactInputSingle((address tokenIn, address tokenOut, uint256 amountIn, uint24 fee, uint160 sqrtPriceLimitX96)) */
const QUOTE_SELECTOR = "c6a5026a";
const POOL_FEE = 500;
const QUOTE_DECIMALS = 6;
/** Past this the pool is close to empty in that direction, and QuoterV2 doesn't say when it ran out half way. */
export const MAX_IMPACT = 0.1;

const word = (n: bigint) => n.toString(16).padStart(64, "0");
const addr = (a: string) => a.toLowerCase().replace(/^0x/, "").padStart(64, "0");

export const quoteCoin = (a: CheckAsset): Address => (a.quote === "USDG" ? USDG : USDC);

/** Dollars → the quote coin's integer; the coin is counted as one dollar, as everywhere on /check. */
export const toQuoteUnits = (usd: number): bigint => BigInt(Math.round(usd * 10 ** QUOTE_DECIMALS));

/** Tokens worth `usd` at `price`, as the 18-decimal integer. Nine significant decimals are plenty for a quote. */
export const toTokenUnits = (usd: number, price: number): bigint => BigInt(Math.floor((usd / price) * 1e9)) * 10n ** 9n;

export function quoteCalldata(tokenIn: string, tokenOut: string, amountIn: bigint): string {
  return `0x${QUOTE_SELECTOR}${addr(tokenIn)}${addr(tokenOut)}${word(amountIn)}${word(BigInt(POOL_FEE))}${word(0n)}`;
}

export interface Side {
  /** Tokens received for a buy, dollars received for a sell. */
  out: number;
  /** Dollars per token over the whole order, fee and price impact included. */
  each: number;
}

/** One side of the trade; null when the pool can't take it (no answer, nothing out, or over MAX_IMPACT from spot). */
export function sideOf(kind: "buy" | "sell", data: string | null, amountIn: bigint, spot: number): Side | null {
  if (data === null || data.length < 64) return null;
  const out = BigInt("0x" + data.slice(0, 64));
  if (out === 0n || amountIn === 0n) return null;
  const tokens = Number(kind === "buy" ? out : amountIn) / 1e18;
  const dollars = Number(kind === "buy" ? amountIn : out) / 10 ** QUOTE_DECIMALS;
  const each = dollars / tokens;
  if (Math.abs(each / spot - 1) > MAX_IMPACT) return null;
  return { out: kind === "buy" ? tokens : dollars, each };
}

export interface TradeQuote {
  stock: string;
  usd: number;
  atMs: number;
  buy: Side | null;
  sell: Side | null;
}

/** Buy `usd` of the stock token, and sell the tokens worth `usd` at `spot`. Throws when no RPC answers. */
export async function readQuote(a: CheckAsset, usd: number, spot: number, signal?: AbortSignal): Promise<TradeQuote> {
  const coin = quoteCoin(a);
  const dollars = toQuoteUnits(usd);
  const tokens = toTokenUnits(usd, spot);
  const calls = [
    { to: QUOTER_V2, data: quoteCalldata(coin, a.wrapper, dollars) },
    { to: QUOTER_V2, data: quoteCalldata(a.wrapper, coin, tokens) },
  ];
  const [, hex] = await batchCalls([{ to: MULTICALL3, data: encodeAggregate3(calls) }], signal);
  const [buy, sell] = decodeAggregate3(hex!, 2) as [string | null, string | null];
  return { stock: a.id, usd, atMs: Date.now(), buy: sideOf("buy", buy, dollars, spot), sell: sideOf("sell", sell, tokens, spot) };
}

/** Uniswap with the pair and the amount already filled in. The visitor's own wallet does everything from there. */
export function uniswapUrl(a: CheckAsset, kind: "buy" | "sell", usd: number, spot: number): string {
  const coin = quoteCoin(a);
  const value = kind === "buy" ? String(Math.round(usd * 100) / 100) : trimmed(Number((usd / spot).toPrecision(6)));
  const [from, to] = kind === "buy" ? [coin, a.wrapper] : [a.wrapper, coin];
  return `${UNISWAP_SWAP}?${new URLSearchParams({ chain: CHAIN_SLUG, inputCurrency: from, outputCurrency: to, value, field: "input" })}`;
}

/** A plain decimal, never 1e-7. */
const trimmed = (n: number) => (n.toFixed(12).includes(".") ? n.toFixed(12).replace(/\.?0+$/, "") : String(n));
