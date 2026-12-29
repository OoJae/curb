/**
 * The work: answer people, take a reading, queue what fired, send what is queued. main.ts wires it to Telegram, the
 * chain and a timer; the tests wire it to fakes.
 */
import { stepGap, stepMarket, parseCommand, type Ask } from "./alerts.ts";
import { CHECK_ASSETS, MAX_BLOCK_SKEW_MS, judge, type CheckReading, type CheckView } from "./shared/check.ts";
import type { Store } from "./store.ts";
import { TelegramError, type Buttons, type Telegram, type Update } from "./telegram.ts";
import * as words from "./words.ts";

/** A gap message older than this is wrong by the time it lands: drop it. */
const GAP_NEWS_MS = 10 * 60_000;
const REOPEN_SEND_MS = 60 * 60_000;
/** A reading older than this is not quoted back when someone sets an alert. */
const QUOTE_MS = 3 * 60_000;
/** Telegram allows about 30 messages a second across all chats. */
const SEND_GAP_MS = 50;
/** Commands per chat per minute before the bot stops answering it. */
const CHAT_PER_MINUTE = 20;

export type Tg = Pick<Telegram, "send" | "edit" | "answer">;
export type Log = (event: string, o?: Record<string, unknown>) => void;

export class Service {
  private store: Store;
  private tg: Tg;
  private log: Log;
  private now: () => number;
  private sleep: (ms: number) => Promise<void>;
  private views = new Map<string, CheckView>();
  private readingMs = 0;
  private recent = new Map<number, number[]>();
  counters = { readings: 0, badReadings: 0, gapsFired: 0, reopensFired: 0, sent: 0, sendErrors: 0, blocked: 0, commands: 0, throttled: 0 };

  constructor(o: { store: Store; tg: Tg; log: Log; now?: () => number; sleep?: (ms: number) => Promise<void> }) {
    this.store = o.store;
    this.tg = o.tg;
    this.log = o.log;
    this.now = o.now ?? Date.now;
    this.sleep = o.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  /** The block time of the last good reading, 0 before the first. */
  get lastReadingMs(): number {
    return this.readingMs;
  }

  // ── readings ───────────────────────────────────────────────────────────────────────────────

  /** Take one reading of every stock and queue the messages it sets off. */
  onReading(r: CheckReading): void {
    // A block from the past would fire on an old price; one we have already seen would count twice.
    if (Math.abs(this.now() - r.blockMs) > MAX_BLOCK_SKEW_MS || r.blockMs <= this.readingMs) {
      this.counters.badReadings += 1;
      this.log("reading-skipped", { block: r.block, ageS: Math.round((this.now() - r.blockMs) / 1000) });
      return;
    }
    this.readingMs = r.blockMs;
    this.counters.readings += 1;
    this.store.tx(() => {
      for (const a of CHECK_ASSETS) {
        const v = judge(r.bySymbol[a.symbol]!, r.blockMs);
        this.views.set(a.id, v);
        this.gaps(a.id, v, r.blockMs);
        this.reopens(a.id, v, r.blockMs);
      }
    });
  }

  private gaps(stock: string, v: CheckView, atMs: number): void {
    for (const al of this.store.of("gap", stock)) {
      if (al.ask.kind !== "gap") continue;
      const { state, fire } = stepGap(al, al.ask.bps, v.gapPct);
      if (state.armed !== al.armed || state.over !== al.over) this.store.setGap(al.id, state);
      if (!fire) continue;
      this.counters.gapsFired += 1;
      this.store.queue(al.chat, words.gapMessage(stock, al.ask.bps, v, atMs), atMs + GAP_NEWS_MS);
    }
  }

  private reopens(stock: string, v: CheckView, atMs: number): void {
    const was = this.store.market(stock);
    const { state, reopened } = stepMarket(was, v, atMs);
    if (state.shutSinceMs !== was.shutSinceMs || state.openedAtMs !== was.openedAtMs) this.store.setMarket(stock, state);
    if (!reopened) return;
    const alerts = this.store.of("reopen", stock);
    this.log("reopened", { stock, alerts: alerts.length });
    for (const al of alerts) this.store.queue(al.chat, words.reopenMessage(stock, v), atMs + REOPEN_SEND_MS);
    this.counters.reopensFired += alerts.length;
  }

  // ── sending ────────────────────────────────────────────────────────────────────────────────

  /** Send what is queued. A message leaves the queue only when Telegram has taken it, or never will. */
  async flush(): Promise<void> {
    for (const m of this.store.pending(this.now())) {
      try {
        await this.tg.send(m.chat, m.text);
        this.store.sent(m.id);
        this.counters.sent += 1;
      } catch (e) {
        const code = e instanceof TelegramError ? e.code : 0;
        if (code === 403 || (code === 400 && /chat not found|deactivated/i.test(String(e)))) {
          this.gone(m.chat);
          continue;
        }
        this.counters.sendErrors += 1;
        this.log("send-error", { code, error: String(e) });
        if (code === 400) this.store.sent(m.id); // Telegram will never take this one: do not block the rest
        else return void (await this.sleep(Math.min(60, (e as TelegramError).retryAfterS ?? 0) * 1000)); // try again next time round
      }
      await this.sleep(SEND_GAP_MS);
    }
  }

  /** The person blocked the bot or deleted the chat: that is a /stop. */
  private gone(chat: number): void {
    this.store.forget(chat);
    this.counters.blocked += 1;
  }

  // ── people ─────────────────────────────────────────────────────────────────────────────────

  private throttled(chat: number): boolean {
    const t = this.now();
    const seen = (this.recent.get(chat) ?? []).filter((x) => t - x < 60_000);
    seen.push(t);
    this.recent.set(chat, seen);
    if (this.recent.size > 5000) for (const [c, xs] of this.recent) if (t - xs[xs.length - 1]! >= 60_000) this.recent.delete(c);
    if (seen.length > CHAT_PER_MINUTE) this.counters.throttled += 1;
    return seen.length > CHAT_PER_MINUTE;
  }

  /** One update from Telegram. Never throws: one bad message must not stop the rest. */
  async onUpdate(u: Update): Promise<void> {
    const chat = u.message?.chat ?? u.callback_query?.message?.chat;
    // Private chats only: in a group one person's /stop or removal would act on everyone's alerts.
    if (!chat || chat.type !== "private" || this.throttled(chat.id)) return;
    try {
      if (u.callback_query) await this.onTap(chat.id, u.callback_query);
      else if (u.message?.text) await this.onText(chat.id, u.message.text);
    } catch (e) {
      if (e instanceof TelegramError && e.code === 403) return this.gone(chat.id);
      this.log("reply-error", { error: e instanceof TelegramError ? String(e) : (e as Error)?.name });
    }
  }

  private async onText(chat: number, text: string): Promise<void> {
    this.counters.commands += 1;
    const c = parseCommand(text);
    if (c.name === "stop") {
      this.store.forget(chat);
      return this.tg.send(chat, words.STOPPED);
    }
    if (c.name === "list") {
      const { text: t, buttons } = this.list(chat);
      return this.tg.send(chat, t, buttons);
    }
    if (c.name === "start" && c.ask) return this.tg.send(chat, this.set(chat, c.ask));
    return this.tg.send(chat, c.name === "start" && c.bad ? words.BAD_LINK : words.HELLO);
  }

  private set(chat: number, ask: Ask): string {
    const fresh = this.now() - this.readingMs < QUOTE_MS ? (this.views.get(ask.stock) ?? null) : null;
    const over = ask.kind === "gap" && fresh !== null && fresh.gapPct !== null && Math.abs(fresh.gapPct) * 100 >= ask.bps;
    const r = this.store.add(chat, ask, !over);
    if (r === "too-many") return words.TOO_MANY;
    if (r === "full") return words.FULL;
    return words.setMessage(ask, fresh, !over);
  }

  private list(chat: number): { text: string; buttons: Buttons } {
    const alerts = this.store.forChat(chat);
    return { text: alerts.length ? words.LIST : words.NONE, buttons: alerts.map((a) => [{ text: `✕ ${words.describe(a.ask)}`, callback_data: `rm:${a.id}` }]) };
  }

  private async onTap(chat: number, q: NonNullable<Update["callback_query"]>): Promise<void> {
    const id = /^rm:(\d{1,15})$/.exec(q.data ?? "")?.[1];
    const removed = id ? this.store.remove(chat, Number(id)) : false;
    await this.tg.answer(q.id, removed ? "Removed" : "Already gone");
    const { text, buttons } = this.list(chat);
    if (removed && q.message) await this.tg.edit(chat, q.message.message_id, text, buttons);
  }
}
