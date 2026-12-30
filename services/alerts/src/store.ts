/**
 * SQLite storage: who wants which alert, each stock's market state, and messages waiting to go out. A chat is a
 * number and nothing else: no name, no username, no message text is ever written.
 */
import { DatabaseSync } from "node:sqlite";
import type { Ask, GapState, MarketState } from "./alerts.ts";

export const MAX_PER_CHAT = 20;

export interface Alert extends GapState {
  id: number;
  chat: number;
  ask: Ask;
}

export interface Outgoing {
  id: number;
  chat: number;
  text: string;
  /** Unix ms after which the news is stale and is dropped unsent. */
  expiresAtMs: number;
}

export class Store {
  private db: DatabaseSync;
  private maxAlerts: number;

  constructor(path: string, maxAlerts = 50_000) {
    this.maxAlerts = maxAlerts;
    this.db = new DatabaseSync(path);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS alerts (
        id INTEGER PRIMARY KEY, chat INTEGER NOT NULL, kind TEXT NOT NULL, stock TEXT NOT NULL, bps INTEGER NOT NULL,
        armed INTEGER NOT NULL, over INTEGER NOT NULL, UNIQUE (chat, kind, stock, bps));
      CREATE TABLE IF NOT EXISTS markets (stock TEXT PRIMARY KEY, shut_since INTEGER, opened_at INTEGER);
      CREATE TABLE IF NOT EXISTS outbox (id INTEGER PRIMARY KEY, chat INTEGER NOT NULL, text TEXT NOT NULL, expires_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v INTEGER NOT NULL);
    `);
  }

  /** All of `fn`'s writes, or none: an alert is marked as fired and its message queued together. */
  tx<T>(fn: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const r = fn();
      this.db.exec("COMMIT");
      return r;
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }

  private row(r: Record<string, unknown>): Alert {
    const stock = String(r.stock);
    const ask: Ask = r.kind === "gap" ? { kind: "gap", stock, bps: Number(r.bps) } : { kind: "reopen", stock };
    return { id: Number(r.id), chat: Number(r.chat), ask, armed: r.armed === 1, over: Number(r.over) };
  }

  /** Adding the same alert twice keeps one. */
  add(chat: number, ask: Ask, armed: boolean): "added" | "exists" | "too-many" | "full" {
    const bps = ask.kind === "gap" ? ask.bps : 0;
    const have = this.db.prepare("SELECT 1 FROM alerts WHERE chat=? AND kind=? AND stock=? AND bps=?").get(chat, ask.kind, ask.stock, bps);
    if (have) return "exists";
    if (Number(this.db.prepare("SELECT count(*) n FROM alerts WHERE chat=?").get(chat)!.n) >= MAX_PER_CHAT) return "too-many";
    if (this.count() >= this.maxAlerts) return "full";
    this.db.prepare("INSERT INTO alerts (chat, kind, stock, bps, armed, over) VALUES (?,?,?,?,?,0)").run(chat, ask.kind, ask.stock, bps, armed ? 1 : 0);
    return "added";
  }

  count(): number {
    return Number(this.db.prepare("SELECT count(*) n FROM alerts").get()!.n);
  }

  chats(): number {
    return Number(this.db.prepare("SELECT count(DISTINCT chat) n FROM alerts").get()!.n);
  }

  forChat(chat: number): Alert[] {
    return this.db.prepare("SELECT * FROM alerts WHERE chat=? ORDER BY id").all(chat).map((r) => this.row(r));
  }

  of(kind: Ask["kind"], stock: string): Alert[] {
    return this.db.prepare("SELECT * FROM alerts WHERE kind=? AND stock=? ORDER BY id").all(kind, stock).map((r) => this.row(r));
  }

  setGap(id: number, s: GapState): void {
    this.db.prepare("UPDATE alerts SET armed=?, over=? WHERE id=?").run(s.armed ? 1 : 0, s.over, id);
  }

  /** Only the chat that owns an alert can remove it. */
  remove(chat: number, id: number): boolean {
    return Number(this.db.prepare("DELETE FROM alerts WHERE id=? AND chat=?").run(id, chat).changes) > 0;
  }

  /** Everything held about a chat. */
  forget(chat: number): void {
    this.db.prepare("DELETE FROM alerts WHERE chat=?").run(chat);
    this.db.prepare("DELETE FROM outbox WHERE chat=?").run(chat);
  }

  market(stock: string): MarketState {
    const r = this.db.prepare("SELECT * FROM markets WHERE stock=?").get(stock);
    return { shutSinceMs: (r?.shut_since as number | null) ?? null, openedAtMs: (r?.opened_at as number | null) ?? null };
  }

  setMarket(stock: string, s: MarketState): void {
    this.db.prepare("INSERT INTO markets VALUES (?,?,?) ON CONFLICT (stock) DO UPDATE SET shut_since=excluded.shut_since, opened_at=excluded.opened_at").run(stock, s.shutSinceMs, s.openedAtMs);
  }

  queue(chat: number, text: string, expiresAtMs: number): void {
    this.db.prepare("INSERT INTO outbox (chat, text, expires_at) VALUES (?,?,?)").run(chat, text, expiresAtMs);
  }

  /** The oldest messages still worth sending; stale ones are dropped here. */
  pending(nowMs: number, limit = 100): Outgoing[] {
    this.db.prepare("DELETE FROM outbox WHERE expires_at < ?").run(nowMs);
    return this.db.prepare("SELECT * FROM outbox ORDER BY id LIMIT ?").all(limit).map((r) => ({ id: Number(r.id), chat: Number(r.chat), text: String(r.text), expiresAtMs: Number(r.expires_at) }));
  }

  sent(id: number): void {
    this.db.prepare("DELETE FROM outbox WHERE id=?").run(id);
  }

  offset(): number {
    return Number(this.db.prepare("SELECT v FROM meta WHERE k='offset'").get()?.v ?? 0);
  }

  setOffset(n: number): void {
    this.db.prepare("INSERT INTO meta VALUES ('offset', ?) ON CONFLICT (k) DO UPDATE SET v=excluded.v").run(n);
  }

  /**
   * Telegram counts updates per bot, so a place in one bot's queue means nothing in another's, and one too far along
   * would make a new bot deaf. A new token for the same bot keeps the place. True when the bot has changed.
   */
  useBot(id: number): boolean {
    const was = this.db.prepare("SELECT v FROM meta WHERE k='bot'").get()?.v;
    if (was === id) return false;
    this.tx(() => {
      this.db.prepare("INSERT INTO meta VALUES ('bot', ?) ON CONFLICT (k) DO UPDATE SET v=excluded.v").run(id);
      this.setOffset(0);
    });
    return true;
  }

  close(): void {
    this.db.close();
  }
}
