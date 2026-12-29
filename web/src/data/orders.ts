/**
 * /order: buy orders that wait for the market to open (src/ReopenOrders.sol).
 *
 * An order is an instruction plus an ERC-20 allowance: the dollars stay in the buyer's wallet until the fill, and the
 * contract never holds money. So the page has to keep two numbers honest: what the wallet has, and what it has allowed
 * the contract to take, against everything the open orders in that coin add up to.
 *
 * `REOPEN_ORDERS` null means there is no contract, and the page isn't built (vite.config.ts).
 */
import { MARKET_CLOCK, REOPEN_ORDERS, USDC, USDG } from "./addresses.ts";
import { erc20Abi } from "./abi/erc20.ts";
import { reopenOrdersAbi } from "./abi/reopenOrders.ts";
import { publicClient } from "./chain.ts";
import { CHECK_ASSETS, type CheckAsset } from "./check.ts";
import type { Address } from "./types.ts";
import type { WriteOutcome, WriteRequest } from "./wallet.ts";

/** The wallet path loads only when a visitor writes. */
const write = async (req: WriteRequest): Promise<WriteOutcome> => (await import("./wallet.ts")).write(req);

export type Coin = "USDG" | "USDC";
export const COINS: Record<Coin, Address> = { USDG, USDC };

/** ReopenOrders.Status, in order. */
export const ORDER_STATUS = ["none", "open", "filled", "cancelled"] as const;
export type OrderStatus = (typeof ORDER_STATUS)[number];

/** ReopenOrders.Verdict, in order. */
export const VERDICTS = [
  "ready",
  "not-open",
  "expired",
  "clock-not-watching",
  "market-shut",
  "not-regular-session",
  "corporate-action",
  "feed-stale",
  "price-pushed-up",
  "not-funded",
] as const;
export type Verdict = (typeof VERDICTS)[number];

export interface OrderView {
  id: number;
  asset: CheckAsset;
  /** Quote coin, 6 decimals. */
  amountIn: bigint;
  placedAtMs: number;
  deadlineMs: number;
  maxPremiumBps: number;
  regularOnly: boolean;
  status: OrderStatus;
  /** Why it isn't filling now; only read for an open order. */
  verdict: Verdict | null;
}

export interface CoinState {
  balance: bigint;
  /** What the wallet lets ReopenOrders take. */
  allowance: bigint;
}

export interface Desk {
  block: number;
  nowMs: number;
  /** Largest order, 6 decimals. */
  maxOrder: bigint;
  coins: Record<Coin, CoinState> | null;
  /** The account's orders, newest first, up to SHOWN_ORDERS. */
  orders: OrderView[];
  /** What all of the account's open orders can still take, those not shown included. */
  committed: Record<Coin, bigint>;
}

export const ordersLive = () => REOPEN_ORDERS !== null;

/** At most this many of an account's newest orders are shown. */
export const SHOWN_ORDERS = 25;

/** The dollars open orders can still take, per coin. Expired ones can't take anything. */
export function committed(orders: readonly OrderView[], nowMs: number): Record<Coin, bigint> {
  const sum = { USDG: 0n, USDC: 0n };
  for (const o of orders) if (o.status === "open" && o.deadlineMs >= nowMs) sum[o.asset.quote] += o.amountIn;
  return sum;
}

/** "Allow" is needed before a new order when the allowance doesn't cover it and every open order in the same coin. */
export function allowanceFor(desk: Desk, coin: Coin, amountIn: bigint): { needed: bigint; enough: boolean } {
  const needed = desk.committed[coin] + amountIn;
  return { needed, enough: (desk.coins?.[coin].allowance ?? 0n) >= needed };
}

/** Dollars in the wallet that no open order is already counting on. */
export function freeBalance(desk: Desk, coin: Coin): bigint {
  const left = (desk.coins?.[coin].balance ?? 0n) - desk.committed[coin];
  return left > 0n ? left : 0n;
}

/**
 * The contract is wired to five markets at deployment. If its list ever differs from /check's, orders would buy the
 * wrong thing, so the page refuses to offer any.
 */
export async function readMarketsMatch(): Promise<boolean> {
  const pc = publicClient();
  const at = { address: REOPEN_ORDERS!, abi: reopenOrdersAbi } as const;
  const [clock, count, ...markets] = (await pc.multicall({
    allowFailure: false,
    contracts: [
      { ...at, functionName: "CLOCK" },
      { ...at, functionName: "marketCount" },
      ...CHECK_ASSETS.map((_, i) => ({ ...at, functionName: "marketOf" as const, args: [BigInt(i)] as const })),
    ],
  } as any)) as unknown as [Address, bigint, ...{ wrapper: Address; quote: Address; pool: Address; feed: Address; wrapperIsToken0: boolean }[]];
  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
  return (
    same(clock, MARKET_CLOCK) &&
    count === BigInt(CHECK_ASSETS.length) &&
    CHECK_ASSETS.every((a, i) => {
      const m = markets[i]!;
      return same(m.wrapper, a.wrapper) && same(m.quote, COINS[a.quote]) && same(m.pool, a.pool) && same(m.feed, a.feed) && m.wrapperIsToken0 === a.isToken0;
    })
  );
}

export async function readDesk(account: Address | null): Promise<Desk> {
  const pc = publicClient();
  const at = { address: REOPEN_ORDERS!, abi: reopenOrdersAbi } as const;
  const block = await pc.getBlock();
  const base = { block: Number(block.number), nowMs: Number(block.timestamp) * 1000 };
  if (!account) {
    return { ...base, maxOrder: await pc.readContract({ ...at, functionName: "MAX_ORDER" }), coins: null, orders: [], committed: { USDG: 0n, USDC: 0n } };
  }
  const erc20 = (coin: Coin) => ({ address: COINS[coin], abi: erc20Abi }) as const;
  const [maxOrder, ids, gBal, gAllow, cBal, cAllow] = (await pc.multicall({
    allowFailure: false,
    contracts: [
      { ...at, functionName: "MAX_ORDER" },
      { ...at, functionName: "idsOf", args: [account] },
      { ...erc20("USDG"), functionName: "balanceOf", args: [account] },
      { ...erc20("USDG"), functionName: "allowance", args: [account, REOPEN_ORDERS!] },
      { ...erc20("USDC"), functionName: "balanceOf", args: [account] },
      { ...erc20("USDC"), functionName: "allowance", args: [account, REOPEN_ORDERS!] },
    ],
  } as any)) as unknown as [bigint, readonly bigint[], bigint, bigint, bigint, bigint];
  const coins = { USDG: { balance: gBal, allowance: gAllow }, USDC: { balance: cBal, allowance: cAllow } };
  // Every order is read, since an old one can still be open and count on the same dollars. Only those shown are checked.
  const all = [...ids].reverse();
  const rows = all.length
    ? ((await pc.multicall({
        allowFailure: false,
        contracts: [
          ...all.map((id) => ({ ...at, functionName: "orderOf", args: [id] })),
          ...all.slice(0, SHOWN_ORDERS).map((id) => ({ ...at, functionName: "check", args: [id] })),
        ],
      } as any)) as unknown[])
    : [];
  const orders = all.map((id, i): OrderView => {
    const o = rows[i] as { amountIn: bigint; placedAt: number; deadline: number; maxPremiumBps: number; market: number; regularOnly: boolean; status: number };
    const status = ORDER_STATUS[o.status] ?? "none";
    return {
      id: Number(id),
      asset: CHECK_ASSETS[o.market]!,
      amountIn: o.amountIn,
      placedAtMs: Number(o.placedAt) * 1000,
      deadlineMs: Number(o.deadline) * 1000,
      maxPremiumBps: o.maxPremiumBps,
      regularOnly: o.regularOnly,
      status,
      verdict: status === "open" ? (VERDICTS[rows[all.length + i] as number] ?? null) : null,
    };
  });
  return { ...base, maxOrder, coins, orders: orders.slice(0, SHOWN_ORDERS), committed: committed(orders, base.nowMs) };
}

// --- writes (each one is a click, simulated first by wallet.ts) ----------------------------------

/** Let the contract take exactly `amount` of the coin, never an unlimited sum. */
export const allow = (coin: Coin, amount: bigint) => write({ address: COINS[coin], abi: erc20Abi, functionName: "approve", args: [REOPEN_ORDERS!, amount] });

export interface NewOrder {
  asset: CheckAsset;
  amountIn: bigint;
  maxPremiumBps: number;
  regularOnly: boolean;
  deadlineS: number;
}

export const place = (o: NewOrder) =>
  write({
    address: REOPEN_ORDERS!,
    abi: reopenOrdersAbi,
    functionName: "place",
    args: [CHECK_ASSETS.indexOf(o.asset), o.amountIn, o.maxPremiumBps, o.regularOnly, o.deadlineS],
  });

export const cancel = (id: number) => write({ address: REOPEN_ORDERS!, abi: reopenOrdersAbi, functionName: "cancel", args: [BigInt(id)] });
