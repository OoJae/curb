import type { RpcFn } from "./tx/sender.ts";

/** One JSON-RPC call. A node's error keeps its `data`, so Sender.decodeRevert can name the revert. */
export const jsonRpc: RpcFn = async (url, method, params) => {
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    signal: AbortSignal.timeout(method === "eth_sendRawTransaction" ? 5_000 : 4_000),
  });
  const j = (await res.json()) as { result?: unknown; error?: { message: string; data?: string } };
  if (j.error) throw Object.assign(new Error(j.error.message), { data: j.error.data });
  return j.result;
};

/** First endpoint that answers, in order. */
export async function rpcAny<T>(rpcs: string[], method: string, params: unknown[]): Promise<T> {
  let last: unknown;
  for (const url of rpcs) {
    try {
      return (await jsonRpc(url, method, params)) as T;
    } catch (e) {
      last = e;
    }
  }
  throw last instanceof Error ? last : new Error(String(last));
}

/**
 * Copied from services/keeper/src/outcome.ts (KM 6.4): `eth_getTransactionCount` asks every endpoint at once and
 * answers with the HIGHEST count received by the time the slowest finished or `graceMs` after the first answer.
 * A lagging endpoint twice returned an old count to the keeper ("nonce too low", 2 and 4 Nov 2026).
 * Every other method passes straight through.
 */
export function maxNonceRpc(raw: RpcFn, rpcs: string[], graceMs = 1_500): RpcFn {
  return async (url, method, params) => {
    if (method !== "eth_getTransactionCount") return raw(url, method, params);
    const targets = rpcs.length > 0 ? rpcs : [url];
    const ns: bigint[] = [];
    const errs: unknown[] = [];
    await new Promise<void>((done) => {
      let left = targets.length;
      let timer: ReturnType<typeof setTimeout> | null = null;
      const settle = () => { if (--left === 0) { if (timer) clearTimeout(timer); done(); } };
      for (const u of targets) {
        let call: Promise<unknown>;
        try { call = Promise.resolve(raw(u, method, params)); } catch (e) { call = Promise.reject(e); }
        call.then(
          (v) => {
            try {
              ns.push(BigInt(v as string));
              if (!timer) timer = setTimeout(done, graceMs);
            } catch (e) { errs.push(e); }
            settle();
          },
          (e) => { errs.push(e); settle(); },
        );
      }
    });
    if (ns.length === 0) throw errs[0] instanceof Error ? errs[0] : new Error(`eth_getTransactionCount failed: ${String(errs[0])}`);
    return "0x" + ns.reduce((a, b) => (a > b ? a : b)).toString(16);
  };
}
