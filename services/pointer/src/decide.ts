/**
 * What the pointer service does next for one wrapper, as a pure function of what the chain says now.
 *
 * ReopenPointer (0x85AB…4471) only believes what it has itself witnessed through MarketClock: an epoch advances
 * on an OPEN observation whose last non-UNKNOWN predecessor was a SHUT one, and the reopen is then bracketed in
 * (shutSeenAt, openedAt]. Somebody has to call `observe` at the right moments, and `recordPrint` inside the print
 * window. Until 6 Dec 2026 that was script/w3/poke.sh on a laptop; this is the same rule, run on a server.
 *
 * Shut and open mean what `observe` itself uses: `primaryCapNow(wrapper) == 0` is shut, anything else is open, and
 * an UNKNOWN regime (stale clock) is neither, so nothing is sent.
 *
 * Per wrapper and tick, at most one action:
 *   shut, pointer says open        -> observe   (witness the shut; without it the next open cannot be a reopen)
 *   shut, never witnessed shut     -> observe   (first shut this pointer sees for the wrapper)
 *   shut, reopen due within REFRESH_LEAD_S and the last shut witness is older than that
 *                                  -> observe   (re-witness the shut, so the reopen bracket is minutes, not hours)
 *   open, pointer says shut        -> observe   (witness the reopen; the epoch advances)
 *   open, latest epoch unprinted, inside [openedAt + PRINT_DELAY, + PRINT_WINDOW]
 *                                  -> recordPrint(epoch)
 */

/** ReopenPointer.PRINT_DELAY and PRINT_WINDOW (seconds), constants in the deployed contract. */
export const PRINT_DELAY_S = 300;
export const PRINT_WINDOW_S = 30 * 60;
/** Margin after readyAt before the first print attempt, for VPS clock vs block.timestamp. */
export const PRINT_MARGIN_S = 5;
/** Re-witness the shut this long before MarketClock's nextTransitionAt. */
export const REFRESH_LEAD_S = 180;

/** IMarketClock.Regime.UNKNOWN */
export const REGIME_UNKNOWN = 0;

export interface Head {
  epoch: number;
  open: boolean;
  lastShutAt: number;
  lastObservedAt: number;
}

export interface EpochInfo {
  shutSeenAt: number;
  openedAt: number;
  printedAt: number;
}

export interface View {
  regime: number;
  cap: bigint;
  /** MarketClock.stateOf(wrapper).nextTransitionAt, unix seconds, 0 if unknown. */
  nextTransitionAt: number;
  head: Head;
  /** epochInfo(wrapper, head.epoch); absent when head.epoch == 0. */
  latest?: EpochInfo;
  nowS: number;
}

export type Action =
  | { kind: "none"; why: string }
  | { kind: "observe"; why: "witness-shut" | "first-shut" | "refresh-shut" | "witness-reopen" }
  | { kind: "print"; epoch: number };

export function decide(v: View): Action {
  if (v.regime === REGIME_UNKNOWN) return { kind: "none", why: "clock-unknown" };

  if (v.cap === 0n) {
    if (v.head.open) return { kind: "observe", why: "witness-shut" };
    if (v.head.lastShutAt === 0) return { kind: "observe", why: "first-shut" };
    const refreshFrom = v.nextTransitionAt - REFRESH_LEAD_S;
    if (v.nextTransitionAt > 0 && v.nowS >= refreshFrom && v.head.lastShutAt < refreshFrom) {
      return { kind: "observe", why: "refresh-shut" };
    }
    return { kind: "none", why: "shut-witnessed" };
  }

  if (!v.head.open) return { kind: "observe", why: "witness-reopen" };

  if (v.head.epoch > 0 && v.latest && v.latest.printedAt === 0) {
    const readyAt = v.latest.openedAt + PRINT_DELAY_S;
    const deadline = readyAt + PRINT_WINDOW_S;
    if (v.nowS < readyAt + PRINT_MARGIN_S) return { kind: "none", why: "print-not-yet" };
    if (v.nowS <= deadline) return { kind: "print", epoch: v.head.epoch };
    return { kind: "none", why: "print-window-missed" };
  }
  return { kind: "none", why: "open" };
}
