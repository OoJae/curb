/**
 * curb-filler: fills waiting orders on ReopenOrders as soon as the contract allows it.
 *
 * `fill` is permissionless and the caller cannot set the price, the amount or who receives, so all this service decides
 * is when to ask: it can be late, or down, and the orders wait. It signs with its own small key, generated on first boot inside the container and
 * encrypted at rest (same rule as the pointer and the keeper). Only the address is logged. It holds gas and nothing else.
 *
 * Every tick: find orders placed since the last tick, ask the contract's own `check` about every open one, simulate
 * `fill` for those that are ready, and send the ones whose simulation succeeds. The price limit lives in `fill`, so a
 * simulation that fails on it costs nothing.
 *
 * DRY_RUN=1 loads no key and sends nothing: it logs what it would send. /healthz on PORT reports the address, the
 * balance and what it is tracking.
 */
import { createServer } from "node:http";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { Interface, ZeroAddress, getAddress } from "ethers";
import { SendBudget, VERDICTS, afterMiss, due, isOver, type Tracked } from "./decide.ts";
import { jsonRpc, maxNonceRpc, rpcAny } from "./rpc.ts";
import { MIN_PASSWORD_LENGTH, loadOrCreateKey } from "./tx/keys.ts";
import { PendingUnresolved, RevertedInSimulation, Sender, builderCodes, normalizeDataSuffix } from "./tx/sender.ts";

const env = (k: string, d = ""): string => (process.env[k] ?? d).trim();

const CFG = {
  chainId: Number(env("CHAIN_ID", "196")),
  orders: env("REOPEN_ORDERS") ? getAddress(env("REOPEN_ORDERS")) : ZeroAddress,
  multicall: getAddress(env("MULTICALL3", "0xcA11bde05977b3631167028862bE2a173976CA11")),
  rpcs: env("RPCS", "https://rpc.xlayer.tech").split(",").map((s) => s.trim()).filter(Boolean),
  dataDir: env("DATA_DIR", "/data"),
  port: Number(env("PORT", "8080")),
  tickMs: Number(env("TICK_MS", "15000")),
  perTick: Number(env("MAX_PER_TICK", "20")),
  perHour: Number(env("MAX_PER_HOUR", "600")),
  dataSuffix: normalizeDataSuffix(env("DATA_SUFFIX")),
  hcUrl: env("HC_URL"),
  dryRun: env("DRY_RUN") === "1",
  minSendWei: BigInt(env("MIN_SEND_WEI", "100000000000000")), // 0.0001 OKB
  lowBalanceWei: BigInt(env("LOW_BALANCE_WEI", "2000000000000000")), // 0.002 OKB
};

const ordersAbi = new Interface([
  "function orderCount() view returns (uint256)",
  "function check(uint256 id) view returns (uint8)",
  "function fill(uint256 id) returns (uint256 received)",
  "error CannotFill(uint8 why)",
  "error PoolRanOut(uint256 spent, uint256 amountIn)",
  "error TooDear(uint256 received, uint256 minimum)",
  "error TooCheap(uint256 received, uint256 maximum)",
  "error MovedThePool()",
  "error Busy()",
  "error UnexpectedCallback()",
]);
const multicallAbi = new Interface(["function aggregate3((address target, bool allowFailure, bytes callData)[] calls) view returns ((bool success, bytes returnData)[])"]);

/** `check` reads a pool, a feed, the clock and a token: up to about 150k gas each. */
const CHECKS_PER_CALL = 50;

function log(event: string, o: Record<string, unknown> = {}): void {
  console.log(JSON.stringify({ t: new Date().toISOString(), event, ...o }, (_k, v) => (typeof v === "bigint" ? v.toString() : v)));
}
const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

const open = new Map<number, Tracked>();
const counters = { ticks: 0, filled: 0, reverted: 0, notYet: 0, sendErrors: 0, readErrors: 0 };
const budget = new SendBudget(CFG.perHour);
let seen = 0; // orders [0, seen) have been looked at
let lastTickOkMs = 0;
let lastPingMs = 0;
let balanceWei = 0n;
let address = "";
let sender: Sender | null = null;
let lastFill: { id: number; atMs: number; hash: string; status: number } | null = null;

const call = (to: string, data: string) => rpcAny<string>(CFG.rpcs, "eth_call", [{ to, data }, "latest"]);

/** Ask `check` about each id. An id whose check itself fails is left out: it is asked again next tick. */
async function checkAll(ids: number[]): Promise<Map<number, (typeof VERDICTS)[number]>> {
  const out = new Map<number, (typeof VERDICTS)[number]>();
  for (let i = 0; i < ids.length; i += CHECKS_PER_CALL) {
    const part = ids.slice(i, i + CHECKS_PER_CALL);
    const calls = part.map((id) => ({ target: CFG.orders, allowFailure: true, callData: ordersAbi.encodeFunctionData("check", [id]) }));
    const [rows] = multicallAbi.decodeFunctionResult("aggregate3", await call(CFG.multicall, multicallAbi.encodeFunctionData("aggregate3", [calls])));
    part.forEach((id, k) => {
      const v = rows[k].success ? VERDICTS[Number(BigInt(rows[k].returnData))] : undefined;
      if (v) out.set(id, v);
    });
  }
  return out;
}

async function tryFill(o: Tracked, canSend: boolean): Promise<"ok" | "halt"> {
  const nowMs = Date.now();
  const data = ordersAbi.encodeFunctionData("fill", [o.id]);
  try {
    if (!canSend) {
      // Dry run or no gas: simulate from any address, since the caller doesn't matter.
      await rpcAny(CFG.rpcs, "eth_call", [{ to: CFG.orders, data, ...(address ? { from: address } : {}) }, "latest"]);
      log(CFG.dryRun ? "would-fill" : "unfunded-skip", { id: o.id, balanceWei });
      o.backoffUntilMs = nowMs + 60_000;
      return "ok";
    }
    const p = await sender!.prepare(CFG.orders, data, { id: `fill:${o.id}:${nowMs}`, kind: "fill", targetMs: nowMs });
    budget.spend(nowMs);
    const r = await sender!.broadcastAndWait(p);
    lastFill = { id: o.id, atMs: nowMs, hash: r.hash, status: r.status };
    log("sent", { id: o.id, hash: r.hash, status: r.status, block: r.blockNumber, gasUsed: r.gasUsed });
    if (r.status === 1) {
      counters.filled += 1;
      open.delete(o.id);
    } else {
      counters.reverted += 1;
      afterMiss(o, "reverted on chain", nowMs);
    }
    return "ok";
  } catch (e) {
    const data = (e as { data?: string }).data;
    const named = e instanceof RevertedInSimulation ? e.reason : typeof data === "string" ? ordersAbi.parseError(data)?.name : undefined;
    if (named) {
      counters.notYet += 1;
      if (o.why !== named) log("not-yet", { id: o.id, why: named });
      afterMiss(o, named, nowMs);
      return "ok";
    }
    counters.sendErrors += 1;
    log("send-error", { id: o.id, error: errMsg(e) });
    afterMiss(o, errMsg(e), nowMs);
    // A transaction still pending at our nonce blocks every later send this tick; the next tick reconciles it.
    return e instanceof PendingUnresolved ? "halt" : "ok";
  }
}

async function tick(): Promise<void> {
  if (address) balanceWei = BigInt(await rpcAny<string>(CFG.rpcs, "eth_getBalance", [address, "latest"]));
  const count = Number(ordersAbi.decodeFunctionResult("orderCount", await call(CFG.orders, ordersAbi.encodeFunctionData("orderCount")))[0]);
  for (; seen < count; seen++) open.set(seen, { id: seen, backoffUntilMs: 0, misses: 0 });

  const verdicts = await checkAll([...open.keys()]);
  for (const [id, v] of verdicts) {
    const o = open.get(id)!;
    if (o.verdict !== v) log("order", { id, verdict: v });
    o.verdict = v;
    if (isOver(v)) open.delete(id);
  }

  const canSend = sender !== null && !CFG.dryRun && balanceWei >= CFG.minSendWei;
  for (const o of due(open.values(), Date.now(), CFG.perTick)) {
    if (canSend && budget.left(Date.now()) <= 0) {
      log("hourly-cap", { perHour: CFG.perHour });
      break;
    }
    if ((await tryFill(o, canSend)) === "halt") break;
  }
}

async function ping(): Promise<void> {
  if (!CFG.hcUrl || Date.now() - lastPingMs < 60_000) return;
  lastPingMs = Date.now();
  try { await fetch(CFG.hcUrl, { signal: AbortSignal.timeout(5_000) }); } catch { /* the next good tick pings again */ }
}

function health() {
  return {
    ok: lastTickOkMs > 0 && Date.now() - lastTickOkMs < 3 * CFG.tickMs + 30_000,
    mode: CFG.dryRun ? "dry-run" : "live",
    address,
    balanceWei: balanceWei.toString(),
    funded: balanceWei >= CFG.minSendWei,
    lowBalance: balanceWei < CFG.lowBalanceWei,
    contract: CFG.orders,
    tickMs: CFG.tickMs,
    lastTickOkMs,
    counters,
    sendsLeftThisHour: budget.left(Date.now()),
    orders: { seen, open: open.size, byVerdict: Object.fromEntries(VERDICTS.map((v) => [v, [...open.values()].filter((o) => o.verdict === v).length]).filter(([, n]) => n)) },
    lastFill,
    attribution: CFG.dataSuffix ? { on: true, codes: builderCodes(CFG.dataSuffix) } : { on: false },
  };
}

async function main(): Promise<void> {
  if (CFG.orders === ZeroAddress) throw new Error("REOPEN_ORDERS is not set");
  if (!CFG.dryRun) {
    const password = process.env.FILLER_KEY_PASSWORD;
    if (!password || password.length < MIN_PASSWORD_LENGTH) {
      throw new Error(`FILLER_KEY_PASSWORD is missing or shorter than ${MIN_PASSWORD_LENGTH} characters (set on the box, never in the repo); DRY_RUN=1 runs without a key`);
    }
    mkdirSync(CFG.dataDir, { recursive: true });
    const key = await loadOrCreateKey(join(CFG.dataDir, "keys", "filler.keystore.json"), password);
    address = key.address;
    log("key", { address, created: key.created });
    sender = new Sender({
      wallet: key.wallet, rpcs: CFG.rpcs, chainId: CFG.chainId, dbPath: join(CFG.dataDir, "filler-outbox.sqlite"),
      errorInterface: ordersAbi, dataSuffix: CFG.dataSuffix, rpc: maxNonceRpc(jsonRpc, CFG.rpcs),
    });
  }
  log("boot", { mode: CFG.dryRun ? "dry-run" : "live", contract: CFG.orders, address, tickMs: CFG.tickMs, attribution: Boolean(CFG.dataSuffix) });

  const server = createServer((req, res) => {
    if (req.url !== "/healthz") return void res.writeHead(404).end();
    const h = health();
    res.writeHead(h.ok ? 200 : 503, { "content-type": "application/json" }).end(JSON.stringify(h));
  });
  server.listen(CFG.port);
  const stop = () => { log("stop"); server.close(); process.exit(0); };
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);

  for (;;) {
    const t0 = Date.now();
    try {
      await tick();
      lastTickOkMs = Date.now();
      await ping();
    } catch (e) {
      counters.readErrors += 1;
      log("tick-error", { error: errMsg(e) });
    }
    counters.ticks += 1;
    await new Promise((r) => setTimeout(r, Math.max(1_000, CFG.tickMs - (Date.now() - t0))));
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => { log("fatal", { error: errMsg(e) }); process.exit(1); });
}
