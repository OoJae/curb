/** Every message the bot sends. Facts read from the chain, never what to do about them. Plain text: no Markdown. */
import { assetById, type Ask } from "./alerts.ts";
import type { CheckView } from "./shared/check.ts";

export const SITE = "https://curb.markets/check";
const link = (stock: string) => `${SITE}?stock=${stock}`;
const name = (stock: string) => assetById(stock)!.name;
const usd = (n: number) => n.toLocaleString("en-US", { style: "currency", currency: "USD" });
export const pct = (bps: number) => `${Number((bps / 100).toFixed(2))}%`;

function utc(ms: number): string {
  const p = new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(ms);
  const g = (t: string) => p.find((x) => x.type === t)?.value ?? "";
  return `${g("weekday")} ${g("day")} ${g("month")}, ${g("hour")}:${g("minute")} UTC`;
}

function gap(v: CheckView): string {
  const g = v.gapPct!;
  return Math.abs(g) < 0.005 ? "level with the last market price" : `${Math.abs(g).toFixed(2)}% ${g > 0 ? "above" : "below"} the last market price`;
}

function prices(v: CheckView): string {
  return `Token: ${usd(v.token!)}\nLast market price: ${usd(v.last!)} (${utc(v.lastAtMs!)})`;
}

const hasGap = (v: CheckView | null): v is CheckView => !!v && v.gapPct !== null;

export function describe(a: Ask): string {
  return a.kind === "gap" ? `${name(a.stock)}: the gap reaches ${pct(a.bps)}, above or below` : `${name(a.stock)}: its market reopens`;
}

export function gapMessage(stock: string, bps: number, v: CheckView, nowMs: number): string {
  const market = v.market.state === "shut" ? (v.market.reopenMs && !v.market.overdue ? `The market is shut until ${utc(v.market.reopenMs)}.` : "The market is shut.") : "The market is open.";
  return `${name(stock)}'s token is ${gap(v)}.\n\n${prices(v)}\n${market}\n\nYou asked to hear when the gap reaches ${pct(bps)}. Read ${utc(nowMs)}; it can move before you look.\n${link(stock)}`;
}

export function reopenMessage(stock: string, v: CheckView): string {
  const now = hasGap(v) ? `The token is ${gap(v)}.\n\n${prices(v)}` : "The price feed hasn't updated yet, so there's no gap to show.";
  return `${name(stock)}'s market is open again. ${now}\n\n${link(stock)}`;
}

export function setMessage(a: Ask, v: CheckView | null, armed: boolean): string {
  const now = hasGap(v) ? ` Right now it's ${gap(v)}.` : "";
  if (a.kind === "reopen") {
    return `Done. I'll tell you when ${name(a.stock)}'s market reopens after a weekend or a holiday.${now}\n\n/alerts shows your alerts. /stop ends them all.`;
  }
  const when = armed
    ? `I'll tell you when ${name(a.stock)}'s token is ${pct(a.bps)} or more away from the last market price.${now}`
    : `${name(a.stock)}'s token is already ${gap(v!)}. I'll tell you the next time it reaches ${pct(a.bps)}, once the gap has closed to ${pct(a.bps / 2)}.`;
  return `Done. ${when}\n\n/alerts shows your alerts. /stop ends them all.`;
}

export const HELLO = `I send alerts for stock tokens on X Layer: when a token drifts from its last market price, or when the stock market reopens.\n\nPick a stock and an alert here:\n${SITE}#alerts\n\n/alerts shows your alerts. /stop ends them all.\n\nI keep your chat number and your alerts, nothing else. /stop deletes both.`;
export const BAD_LINK = `That link doesn't name an alert I know. Pick one here:\n${SITE}#alerts`;
export const NONE = `You have no alerts. Pick one here:\n${SITE}#alerts`;
export const STOPPED = "Stopped. I've deleted your alerts and your chat number.";
export const TOO_MANY = "You have 20 alerts, which is the most I keep for one chat. Remove one with /alerts first.";
export const FULL = "I can't take more alerts right now. Please try again later.";
export const LIST = "Your alerts. Tap one to remove it.";
