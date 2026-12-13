/**
 * curb-pointer: witnesses shuts and reopens on ReopenPointer and records each reopen's print, 24/7.
 *
 * Replaces script/w3/poke.sh, which ran from a laptop with the curb-desk key (last observation 25 Sep 2026).
 * `observe` and `recordPrint` are permissionless and idempotent, so this service signs with its own small key,
 * generated on first boot inside the container and encrypted at rest (same rule as host B and the keeper:
 * the password is generated on the box, never printed, never copied off). Only the address is logged.
 *
 * Every tick (TICK_MS), for each wrapper: read MarketClock (regime, primaryCapNow, nextTransitionAt) and the
 * pointer's head (and latest epoch), let decide.ts pick at most one action, simulate it, send it, wait for the
 * receipt. A reverted simulation (print guard, already printed, a lagging read) costs nothing and is retried
 * after RETRY_MS. Every transaction carries the X Layer Builder Code (DATA_SUFFIX, ERC-8021).
 *
 * DRY_RUN=1 loads no key and sends nothing: it logs what it would send. /healthz on PORT reports the address,
 * balance, per-wrapper state and counters.
 */
import { createServer } from "node:http";
import { join } from "node:path";
import { mkdirSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { Interface, getAddress } from "ethers";
import { loadOrCreateKey, MIN_PASSWORD_LENGTH } from "./tx/keys.ts";
import { Sender, RevertedInSimulation, PendingUnresolved, builderCodes, normalizeDataSuffix } from "./tx/sender.ts";
import { jsonRpc, rpcAny, maxNonceRpc } from "./rpc.ts";
import { decide, type Action, type EpochInfo, type Head, type View } from "./decide.ts";

const DEFAULT_WRAPPERS = [
  "wTCENTx:0x41333Df9E7639188BBfca5522dC4844398Af9f9E",
  "wXIAOx:0x076CF393E701839FC7a5832D2c68AaFA235682AE",
  "wMEITx:0xad1b65C8556957cf23d1B5e9accdc449b415fA97",
  "wNVDAx:0xa8ddb5Cd96b5222AFe198316E9A57CAA642850D5",
  "wAAPLx:0x943BF64D566c32A2Bcd41AC92FB63C111cC9De8f",
].join(",");

const env = (k: string, d = ""): string => (process.env[k] ?? d).trim();

export function parseWrappers(raw: string): { symbol: string; wrapper: string }[] {
  return raw.split(",").map((s) => s.trim()).filter(Boolean).map((pair) => {
    const [symbol, addr] = pair.split(":");
    if (!symbol || !addr) throw new Error(`WRAPPERS entry '${pair}' is not symbol:address`);
    return { symbol, wrapper: getAddress(addr) };
  });
}

const CFG = {
  chainId: Number(env("CHAIN_ID", "196")),
  clock: getAddress(env("CLOCK", "0x160Dc415902971a7a9B5ade7f43005b36FE5B09b")),
  pointer: getAddress(env("POINTER", "0x85AB0FebdFa7201E65eA01bd3e4CC6F9c0Ac4471")),
  rpcs: env("RPCS", "https://rpc.xlayer.tech").split(",").map((s) => s.trim()).filter(Boolean),
  dataDir: env("DATA_DIR", "/data"),
  port: Number(env("PORT", "8080")),
  tickMs: Number(env("TICK_MS", "10000")),
  retryMs: Number(env("RETRY_MS", "30000")),
  // Malformed attribution must stop the boot, never send unattributed or mis-attributed transactions.
  dataSuffix: normalizeDataSuffix(env("DATA_SUFFIX")),
  wrappers: parseWrappers(env("WRAPPERS", DEFAULT_WRAPPERS)),
  hcUrl: env("HC_URL"),
  dryRun: env("DRY_RUN") === "1",
  /** Below this the service sends nothing (the Sender reserves gasLimit x maxFee, about 0.000024 OKB). */
  minSendWei: BigInt(env("MIN_SEND_WEI", "100000000000000")), // 0.0001 OKB
  /** /healthz flags lowBalance below this. */
  lowBalanceWei: BigInt(env("LOW_BALANCE_WEI", "2000000000000000")), // 0.002 OKB
};

const clockAbi = new Interface([
  "function regime(address) view returns (uint8)",
  "function primaryCapNow(address) view returns (uint128)",
  "function stateOf(address) view returns ((uint8 regime, uint128 primaryCapUsd, uint64 nextTransitionAt, uint64 observedAt, uint32 multiplierNonce, bool halted))",
]);
const pointerAbi = new Interface([
  "function observe(address wrapper) returns (uint32 epoch, bool open)",
  "function recordPrint(address wrapper, uint32 epoch) returns (uint128 print)",
  "function headOf(address wrapper) view returns ((uint32 epoch, bool open, uint64 lastShutAt, uint64 lastObservedAt))",
  "function epochInfo(address wrapper, uint32 epoch) view returns ((uint64 shutSeenAt, uint64 openedAt, uint64 openedBlock, uint128 print, uint64 printedAt))",
  "error UnknownEpoch()",
  "error AlreadyPrinted()",
  "error PrintTooEarly(uint64 readyAt)",
  "error PrintTooLate(uint64 deadline)",
  "error MarketShut()",
]);

function log(event: string, o: Record<string, unknown> = {}): void {
  console.log(JSON.stringify({ t: new Date().toISOString(), event, ...o }, (_k, v) => (typeof v === "bigint" ? v.toString() : v)));
}
const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

async function view(iface: Interface, to: string, fn: string, args: unknown[]) {
  const data = iface.encodeFunctionData(fn, args);
  const out = await rpcAny<string>(CFG.rpcs, "eth_call", [{ to, data }, "latest"]);
  return iface.decodeFunctionResult(fn, out);
}

export async function readView(wrapper: string, nowS: number): Promise<View> {
  const [r, c, s, h] = await Promise.all([
    view(clockAbi, CFG.clock, "regime", [wrapper]),
    view(clockAbi, CFG.clock, "primaryCapNow", [wrapper]),
    view(clockAbi, CFG.clock, "stateOf", [wrapper]),
    view(pointerAbi, CFG.pointer, "headOf", [wrapper]),
  ]);
  const hh = h[0];
  const head: Head = { epoch: Number(hh.epoch), open: Boolean(hh.open), lastShutAt: Number(hh.lastShutAt), lastObservedAt: Number(hh.lastObservedAt) };
  let latest: EpochInfo | undefined;
  if (head.epoch > 0) {
    const e = (await view(pointerAbi, CFG.pointer, "epochInfo", [wrapper, head.epoch]))[0];
    latest = { shutSeenAt: Number(e.shutSeenAt), openedAt: Number(e.openedAt), printedAt: Number(e.printedAt) };
  }
  return { regime: Number(r[0]), cap: BigInt(c[0]), nextTransitionAt: Number(s[0].nextTransitionAt), head, latest, nowS };
}

interface AssetState {
  symbol: string;
  wrapper: string;
  regime?: number;
  cap?: string;
  nextTransitionAt?: number;
  head?: Head;
  latest?: EpochInfo;
  decision?: string;
  lastSend?: { atMs: number; action: string; hash?: string; status?: number; error?: string };
  backoffUntilMs: number;
  readError?: string;
}

const assets: AssetState[] = CFG.wrappers.map((w) => ({ ...w, backoffUntilMs: 0 }));
const counters = { ticks: 0, observe: 0, print: 0, reverted: 0, simReverted: 0, sendErrors: 0, readErrors: 0 };
let lastTickOkMs = 0;
let lastPingMs = 0;
let balanceWei = 0n;
let address = "";
let sender: Sender | null = null;

const describe = (a: Action) => (a.kind === "none" ? `none:${a.why}` : a.kind === "observe" ? `observe:${a.why}` : `print:${a.epoch}`);

async function send(st: AssetState, action: Exclude<Action, { kind: "none" }>, nowMs: number): Promise<"ok" | "halt"> {
  const data = action.kind === "observe"
    ? pointerAbi.encodeFunctionData("observe", [st.wrapper])
    : pointerAbi.encodeFunctionData("recordPrint", [st.wrapper, action.epoch]);
  const label = describe(action);
  const id = `${label}:${st.symbol}:${nowMs}`;
  try {
    const p = await sender!.prepare(CFG.pointer, data, { id, kind: action.kind, targetMs: nowMs });
    const r = await sender!.broadcastAndWait(p);
    st.lastSend = { atMs: nowMs, action: label, hash: r.hash, status: r.status };
    if (r.status === 1) {
      counters[action.kind] += 1;
    } else {
      counters.reverted += 1;
      st.backoffUntilMs = nowMs + CFG.retryMs;
    }
    log("sent", { symbol: st.symbol, action: label, hash: r.hash, status: r.status, block: r.blockNumber, gasUsed: r.gasUsed });
    return "ok";
  } catch (e) {
    st.backoffUntilMs = nowMs + CFG.retryMs;
    if (e instanceof RevertedInSimulation) {
      counters.simReverted += 1;
      st.lastSend = { atMs: nowMs, action: label, error: `simulation reverted: ${e.reason}` };
      log("simulation-reverted", { symbol: st.symbol, action: label, reason: e.reason });
      return "ok";
    }
    counters.sendErrors += 1;
    st.lastSend = { atMs: nowMs, action: label, error: errMsg(e) };
    log("send-error", { symbol: st.symbol, action: label, error: errMsg(e) });
    // A transaction still pending at our nonce blocks every later send this tick; the next tick reconciles it.
    return e instanceof PendingUnresolved ? "halt" : "ok";
  }
}

async function tick(): Promise<boolean> {
  const nowMs = Date.now();
  const nowS = Math.floor(nowMs / 1000);
  let clean = true;
  if (address) {
    try { balanceWei = BigInt(await rpcAny<string>(CFG.rpcs, "eth_getBalance", [address, "latest"])); } catch (e) { clean = false; log("balance-error", { error: errMsg(e) }); }
  }
  const canSend = sender !== null && !CFG.dryRun && balanceWei >= CFG.minSendWei;
  for (const st of assets) {
    let v: View;
    try {
      v = await readView(st.wrapper, nowS);
      st.readError = undefined;
    } catch (e) {
      clean = false;
      counters.readErrors += 1;
      st.readError = errMsg(e);
      log("read-error", { symbol: st.symbol, error: st.readError });
      continue;
    }
    st.regime = v.regime; st.cap = v.cap.toString(); st.nextTransitionAt = v.nextTransitionAt; st.head = v.head; st.latest = v.latest;
    const action = decide(v);
    const label = describe(action);
    if (label !== st.decision) log("decision", { symbol: st.symbol, decision: label, regime: v.regime, cap: v.cap, head: v.head, nextTransitionAt: v.nextTransitionAt });
    st.decision = label;
    if (action.kind === "none" || nowMs < st.backoffUntilMs) continue;
    if (!canSend) {
      log(CFG.dryRun ? "would-send" : "unfunded-skip", { symbol: st.symbol, action: label, balanceWei });
      st.backoffUntilMs = nowMs + CFG.retryMs; // log it every RETRY_MS, not every tick
      continue;
    }
    if ((await send(st, action, nowMs)) === "halt") break;
  }
  return clean;
}

async function ping(): Promise<void> {
  if (!CFG.hcUrl || Date.now() - lastPingMs < 60_000) return;
  lastPingMs = Date.now();
  try { await fetch(CFG.hcUrl, { signal: AbortSignal.timeout(5_000) }); } catch { /* the next good tick pings again */ }
}

function health() {
  const ok = lastTickOkMs > 0 && Date.now() - lastTickOkMs < 3 * CFG.tickMs + 30_000;
  return {
    ok,
    mode: CFG.dryRun ? "dry-run" : "live",
    address,
    balanceWei: balanceWei.toString(),
    funded: balanceWei >= CFG.minSendWei,
    lowBalance: balanceWei < CFG.lowBalanceWei,
    pointer: CFG.pointer,
    clock: CFG.clock,
    tickMs: CFG.tickMs,
    lastTickOkMs,
    counters,
    attribution: CFG.dataSuffix ? { on: true, codes: builderCodes(CFG.dataSuffix) } : { on: false },
    assets: assets.map((a) => ({
      symbol: a.symbol, wrapper: a.wrapper, regime: a.regime, cap: a.cap, nextTransitionAt: a.nextTransitionAt,
      head: a.head, latest: a.latest, decision: a.decision, lastSend: a.lastSend, readError: a.readError,
    })),
  };
}

async function main(): Promise<void> {
  log("attribution", CFG.dataSuffix ? { on: true, codes: builderCodes(CFG.dataSuffix) } : { on: false, note: "DATA_SUFFIX unset: transactions carry no Builder Code" });
  if (!CFG.dryRun) {
    const password = process.env.POINTER_KEY_PASSWORD;
    if (!password || password.length < MIN_PASSWORD_LENGTH) {
      throw new Error(`POINTER_KEY_PASSWORD is missing or shorter than ${MIN_PASSWORD_LENGTH} characters (set on the box, never in the repo); DRY_RUN=1 runs without a key`);
    }
    mkdirSync(CFG.dataDir, { recursive: true });
    const key = await loadOrCreateKey(join(CFG.dataDir, "keys", "pointer.keystore.json"), password);
    address = key.address;
    log("key", { address, created: key.created });
    sender = new Sender({
      wallet: key.wallet, rpcs: CFG.rpcs, chainId: CFG.chainId, dbPath: join(CFG.dataDir, "pointer-outbox.sqlite"),
      errorInterface: pointerAbi, dataSuffix: CFG.dataSuffix, rpc: maxNonceRpc(jsonRpc, CFG.rpcs),
    });
  }
  log("boot", { mode: CFG.dryRun ? "dry-run" : "live", pointer: CFG.pointer, clock: CFG.clock, address, wrappers: CFG.wrappers, tickMs: CFG.tickMs });

  const server = createServer((req, res) => {
    if (req.url === "/healthz") {
      const h = health();
      res.writeHead(h.ok ? 200 : 503, { "content-type": "application/json" });
      res.end(JSON.stringify(h));
      return;
    }
    res.writeHead(404).end();
  });
  server.listen(CFG.port);
  const stop = () => { log("stop"); server.close(); process.exit(0); };
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);

  for (;;) {
    const t0 = Date.now();
    try {
      if (await tick()) {
        lastTickOkMs = Date.now();
        await ping();
      }
      counters.ticks += 1;
    } catch (e) {
      log("tick-error", { error: errMsg(e) });
    }
    await new Promise((r) => setTimeout(r, Math.max(1_000, CFG.tickMs - (Date.now() - t0))));
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => { log("fatal", { error: errMsg(e) }); process.exit(1); });
}
