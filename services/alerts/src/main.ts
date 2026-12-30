/**
 * curb-alerts: Telegram alerts for the five stock tokens on curb.markets/check.
 *
 * Once a minute it takes the same reading the page takes (src/shared is a copy of the site's own code, pinned by a
 * test) and messages the people whose alert it sets off. It holds no wallet and sends no transaction. It needs no
 * open port for people: it asks Telegram for new messages. /healthz on PORT is for monitoring only.
 *
 * TELEGRAM_BOT_TOKEN comes from the environment and is never logged. TELEGRAM_API can point at a fake for a rehearsal.
 */
import { createServer } from "node:http";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { readCheck } from "./shared/check.ts";
import { Service } from "./service.ts";
import { Store } from "./store.ts";
import { Telegram } from "./telegram.ts";

const env = (k: string, d = "") => (process.env[k] ?? d).trim();
const CFG = {
  dataDir: env("DATA_DIR", "/data"),
  port: Number(env("PORT", "8080")),
  readMs: Number(env("READ_MS", "60000")),
  hcUrl: env("HC_URL"),
};

const log = (event: string, o: Record<string, unknown> = {}) => console.log(JSON.stringify({ t: new Date().toISOString(), event, ...o }));
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

mkdirSync(CFG.dataDir, { recursive: true });
const store = new Store(join(CFG.dataDir, "alerts.sqlite"));
const tg = new Telegram(env("TELEGRAM_BOT_TOKEN"), env("TELEGRAM_API") || undefined);
const service = new Service({ store, tg, log });
const stopping = new AbortController();
let lastPollMs = 0;

/** Read, queue, send. A failed read is logged and tried again next time; nothing fires on a guess. */
async function readings(): Promise<void> {
  while (!stopping.signal.aborted) {
    const t0 = Date.now();
    try {
      service.onReading(await readCheck());
      if (CFG.hcUrl) void fetch(CFG.hcUrl, { signal: AbortSignal.timeout(5_000) }).catch(() => undefined);
    } catch (e) {
      log("read-error", { error: e instanceof Error ? e.message : String(e) });
    }
    await service.flush().catch((e) => log("flush-error", { error: (e as Error).name }));
    await sleep(Math.max(1_000, CFG.readMs - (Date.now() - t0)));
  }
}

async function people(): Promise<void> {
  let wait = 1_000;
  while (!stopping.signal.aborted) {
    try {
      const batch = await tg.updates(store.offset(), stopping.signal);
      lastPollMs = Date.now();
      wait = 1_000;
      for (const u of batch) {
        await service.onUpdate(u);
        store.setOffset(u.update_id + 1);
      }
    } catch (e) {
      if (stopping.signal.aborted) return;
      log("poll-error", { error: String(e) });
      await sleep(wait);
      wait = Math.min(wait * 2, 60_000);
    }
  }
}

function health() {
  const now = Date.now();
  const readingAgeS = service.lastReadingMs ? Math.round((now - service.lastReadingMs) / 1000) : null;
  const pollAgeS = lastPollMs ? Math.round((now - lastPollMs) / 1000) : null;
  return { ok: readingAgeS !== null && readingAgeS < 300 && pollAgeS !== null && pollAgeS < 180, readingAgeS, pollAgeS, alerts: store.count(), chats: store.chats(), counters: service.counters };
}

const server = createServer((req, res) => {
  if (req.url !== "/healthz") return void res.writeHead(404).end();
  const h = health();
  res.writeHead(h.ok ? 200 : 503, { "content-type": "application/json" });
  res.end(JSON.stringify(h));
});
server.listen(CFG.port);

for (const s of ["SIGTERM", "SIGINT"] as const) {
  process.on(s, () => {
    log("stop");
    stopping.abort();
    server.close();
    store.close();
    process.exit(0);
  });
}

const { id, username } = await tg.me();
if (store.useBot(id)) log("new-bot", { bot: username });
log("boot", { bot: username, readMs: CFG.readMs, alerts: store.count() });
await Promise.all([readings(), people()]);
