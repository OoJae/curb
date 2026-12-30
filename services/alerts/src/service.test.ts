import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { CHECK_ASSETS, type CheckReading } from "./shared/check.ts";
import { Service } from "./service.ts";
import { MAX_PER_CHAT, Store } from "./store.ts";
import { Telegram, TelegramError, type Buttons, type Update } from "./telegram.ts";

const T0 = Date.parse("2026-12-27T21:30:00Z"); // a Sunday, market shut

function rig(o: { maxAlerts?: number } = {}) {
  let now = T0;
  const sent: { chat: number; text: string; buttons?: Buttons }[] = [];
  const edits: { text: string; buttons: Buttons }[] = [];
  const answers: string[] = [];
  const logs: string[] = [];
  let fail: ((chat: number) => Error | null) = () => null;
  const store = new Store(":memory:", o.maxAlerts);
  const service = new Service({
    store,
    tg: {
      async send(chat, text, buttons) {
        const e = fail(chat);
        if (e) throw e;
        sent.push({ chat, text, buttons });
      },
      async edit(_c, _m, text, buttons) { edits.push({ text, buttons }); },
      async answer(_id, text) { answers.push(text); },
    },
    log: (e, x) => logs.push(JSON.stringify({ e, ...x })),
    now: () => now,
    sleep: async () => {},
  });
  let block = 0;
  /** One minute later: every stock at `gap` percent from a last price of $100. */
  const read = async (gap: number | null, s: { open?: boolean; feedAgeMs?: number; ageMs?: number } = {}) => {
    now += 60_000;
    const blockMs = now - (s.ageMs ?? 1_000);
    const bySymbol: CheckReading["bySymbol"] = {};
    for (const a of CHECK_ASSETS) {
      bySymbol[a.symbol] = {
        token: gap === null ? null : 100 + gap,
        feed: { price: 100, updatedAtMs: blockMs - (s.feedAgeMs ?? 40 * 3_600_000) },
        clock: { regime: s.open ? 2 : 1, cap: s.open ? 1n : 0n, nextTransitionAt: 0, observedAt: blockMs / 1000 - 60, multiplierNonce: 0, halted: false },
        sharesPerToken: 1,
      };
    }
    service.onReading({ block: ++block, blockMs, bySymbol });
    await service.flush();
  };
  let id = 0;
  const say = (chat: number, text: string, type = "private") => service.onUpdate({ update_id: ++id, message: { chat: { id: chat, type }, text } });
  const tap = (chat: number, data: string) => service.onUpdate({ update_id: ++id, callback_query: { id: "q", data, message: { message_id: 1, chat: { id: chat, type: "private" } } } });
  return { store, service, sent, edits, answers, logs, read, say, tap, setFail: (f: typeof fail) => (fail = f), tick: (ms: number) => (now += ms), now: () => now };
}

test("the whole path: link, confirmation, one alert, removal", async () => {
  const r = rig();
  await r.read(0.4);
  await r.say(7, "/start nvidia_g200");
  assert.match(r.sent[0]!.text, /^Done\. I'll tell you when Nvidia's token is 2% or more away from the last market price\. Right now it's 0\.40% above the last market price\./);
  await r.read(2.08);
  assert.equal(r.sent.length, 1, "one reading is not enough");
  await r.read(2.08);
  assert.equal(r.sent.length, 2);
  assert.equal(r.sent[1]!.chat, 7);
  assert.match(r.sent[1]!.text, /^Nvidia's token is 2\.08% above the last market price\.\n\nToken: \$102\.08\nLast market price: \$100\.00 \(.* UTC\)\nThe market is shut until Mon 28 Dec, 01:00 UTC\./);
  assert.match(r.sent[1]!.text, /curb\.markets\/check\?stock=nvidia$/);
  await r.read(2.5);
  await r.read(2.5);
  assert.equal(r.sent.length, 2, "quiet while it stays out there");

  await r.say(7, "/alerts");
  const button = r.sent[2]!.buttons![0]![0]!;
  assert.match(button.text, /Nvidia: the gap reaches 2%/);
  await r.tap(8, button.callback_data); // someone else's id
  assert.equal(r.store.forChat(7).length, 1);
  assert.equal(r.answers.at(-1), "Already gone");
  await r.tap(7, button.callback_data);
  assert.equal(r.store.forChat(7).length, 0);
  assert.match(r.edits.at(-1)!.text, /no alerts/);
});

test("an alert set while the gap is already past the line says so and waits", async () => {
  const r = rig();
  await r.read(-2.5);
  await r.say(7, "/start tesla_g200");
  assert.match(r.sent[0]!.text, /Tesla's token is already 2\.50% below the last market price\. I'll tell you the next time it reaches 2%, once the gap has closed to 1%\./);
  await r.read(-2.5);
  await r.read(-2.5);
  assert.equal(r.sent.length, 1);
  await r.read(-0.9);
  await r.read(-2.5);
  await r.read(-2.5);
  assert.equal(r.sent.length, 2);
});

test("the reopen message goes to everyone who asked, once", async () => {
  const r = rig();
  await r.say(1, "/start sp500_r");
  await r.say(2, "/start sp500_r");
  await r.say(3, "/start nvidia_r");
  for (let i = 0; i < 20; i++) await r.read(1);
  assert.equal(r.sent.length, 3);
  await r.read(0.2, { open: true });
  assert.equal(r.sent.length, 3, "waits for the price feed");
  await r.read(0.2, { open: true, feedAgeMs: 5_000 });
  assert.deepEqual(r.sent.slice(3).map((s) => s.chat).sort(), [1, 2, 3]);
  assert.match(r.sent[3]!.text, /market is open again\. The token is 0\.20% above the last market price\./);
  await r.read(0.2, { open: true, feedAgeMs: 5_000 });
  assert.equal(r.sent.length, 6);
});

test("nothing fires on a failed, stale or repeated reading", async () => {
  const r = rig();
  await r.say(7, "/start nvidia_g200");
  await r.read(null);
  await r.read(3, { ageMs: 6 * 60_000 });
  await r.read(3, { ageMs: 6 * 60_000 });
  await r.read(3, { ageMs: -6 * 60_000 });
  assert.equal(r.sent.length, 1);
  assert.equal(r.service.counters.badReadings, 3);
});

test("a restart keeps alerts, half-confirmed gaps and unsent messages", async () => {
  const r = rig();
  await r.say(7, "/start nvidia_g200");
  r.setFail(() => new TelegramError("sendMessage", 0, "TimeoutError"));
  await r.read(2.2);
  await r.read(2.2);
  assert.equal(r.store.pending(r.now()).length, 1, "kept while Telegram is unreachable");
  r.setFail(() => null);
  await r.service.flush();
  assert.equal(r.sent.length, 2);
  assert.equal(r.store.pending(r.now()).length, 0);
});

test("a message that could not be sent in time is dropped, not delivered late", async () => {
  const r = rig();
  await r.say(7, "/start nvidia_g200");
  r.setFail(() => new TelegramError("sendMessage", 429, "Too Many Requests", 1));
  await r.read(2.2);
  await r.read(2.2);
  r.setFail(() => null);
  r.tick(11 * 60_000);
  await r.service.flush();
  assert.equal(r.sent.length, 1);
});

test("someone who blocked the bot is forgotten, and the rest still hear", async () => {
  const r = rig();
  for (const c of [1, 2, 3]) await r.say(c, "/start nvidia_g200");
  r.setFail((c) => (c === 2 ? new TelegramError("sendMessage", 403, "Forbidden: bot was blocked by the user") : null));
  await r.read(2.2);
  await r.read(2.2);
  assert.deepEqual(r.sent.slice(3).map((s) => s.chat), [1, 3]);
  assert.equal(r.store.forChat(2).length, 0);
});

test("limits: one of each, 20 a chat, a total, private chats, and no flooding", async () => {
  const r = rig({ maxAlerts: 25 });
  await r.say(1, "/start nvidia_g200");
  await r.say(1, "/start nvidia_g200");
  assert.equal(r.store.count(), 1);
  r.tick(60_001);
  for (let i = 0; i < 19; i++) await r.say(1, `/start tesla_g${300 + i}`);
  r.tick(60_001);
  await r.say(1, "/start spacex_r");
  assert.equal(r.store.forChat(1).length, MAX_PER_CHAT);
  assert.match(r.sent.at(-1)!.text, /You have 20 alerts/);
  for (let i = 0; i < 6; i++) await r.say(2, `/start tesla_g${300 + i}`);
  assert.equal(r.store.count(), 25);
  assert.match(r.sent.at(-1)!.text, /can't take more/);
  await r.say(-5, "/start nvidia_r", "supergroup");
  assert.equal(r.store.forChat(-5).length, 0);
  const before = r.sent.length;
  for (let i = 0; i < 50; i++) await r.say(9, "hello");
  assert.equal(r.sent.length - before, 20);
});

test("/stop deletes everything held about a chat, queued messages too", async () => {
  const r = rig();
  await r.say(7, "/start nvidia_g200");
  r.store.queue(7, "x", r.now() + 60_000);
  await r.say(7, "/stop");
  assert.equal(r.store.forChat(7).length, 0);
  assert.equal(r.store.pending(r.now()).length, 0);
});

test("the token never reaches an error or a log", async () => {
  const token = "123456789:" + "S".repeat(35);
  const server = createServer((_q, res) => res.writeHead(200, { "content-type": "application/json" }).end('{"ok":false,"error_code":401,"description":"Unauthorized"}'));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as { port: number }).port;
  const errors: unknown[] = [];
  await new Telegram(token, `http://127.0.0.1:${port}`).me().catch((e) => errors.push(e));
  server.close();
  await new Telegram(token, "http://127.0.0.1:1").me().catch((e) => errors.push(e));
  await new Telegram(token, "http://bad host").me().catch((e) => errors.push(e));
  assert.equal(errors.length, 3);
  for (const e of errors) {
    assert.ok(e instanceof TelegramError);
    assert.ok(!`${e} ${e.stack} ${JSON.stringify(e)} ${String(e.cause)}`.includes("SSSS"));
  }
  assert.throws(() => new Telegram("nope"), /TELEGRAM_BOT_TOKEN/);
});

test("a different bot starts at the beginning of its own queue; a new token for the same bot does not", () => {
  const s = new Store(":memory:");
  s.setOffset(900_000_000);
  assert.equal(s.useBot(111), true); // a store from before bots were remembered
  assert.equal(s.offset(), 0);
  s.setOffset(42);
  assert.equal(s.useBot(111), false);
  assert.equal(s.offset(), 42);
  assert.equal(s.useBot(222), true);
  assert.equal(s.offset(), 0);
  s.close();
});
