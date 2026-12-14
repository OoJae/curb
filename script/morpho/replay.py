#!/usr/bin/env python3
"""Replay a proposed MarketClock-gated oracle rule over the eight xStock/USDC Morpho Blue
markets on X Layer (chain 196).

Rule replayed (per market, per second):
    price() = existing MorphoChainlinkOracleV2 price, EXCEPT it reverts when
    MarketClock.regime(wrapper) != UNKNOWN and any of
      A  clock says shut  and feed age >= 15 min                 ("MarketShut")
      B  clock says open  and feed age >= 60 min in the regular session (regime MARKET), or
         >= --offhours-max-age-s in the extended and overnight sessions  ("FeedBehindMarket")
         (the deployed windows are 60 min and 4 h: run with --offhours-max-age-s 14400;
         the default, 3600, is the first version's single 60-minute window)
      C  MarketClock.isInMultiplierBlackout(wrapper)
    and it never reverts when feed age > 120 h.
    shut = regime == CLOSED or primaryCapNow == 0 or stateOf.halted; open = not shut.
    feed age = block.timestamp - feed.latestRoundData().updatedAt

Read-only: eth_call / eth_getBlockByNumber / eth_getTransactionReceipt / eth_getLogs
against the public RPC, plus the Morpho GraphQL API for market metadata. Transactions come
from Morpho's own event logs on chain (every block since market creation); the API's
transaction list is fetched only to report where it disagrees, because it was found to be
incomplete (wSPYx ended on 8 Dec 2026 05:12 UTC). Python 3 stdlib only:

    python3 -I replay.py --cache DIR --out FILE.json [--grid 100] [--refresh-head]

Everything fetched is cached under --cache, so a rerun with the same pinned head only
recomputes. --refresh-head re-pins the head to the latest block and fetches the delta.
"""
import argparse
import bisect
import gzip
import json
import os
import sys
import threading
import time
import urllib.error
import urllib.request
from collections import Counter, defaultdict
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone

RPC_URL = "https://rpc.xlayer.tech"
MORPHO_API = "https://blue-api.morpho.org/graphql"
CHAIN_ID = 196

MORPHO = "0xeb00C490E888286357dC5B0a35D37D9260D11Ab5"
CLOCK = "0x160Dc415902971a7a9B5ade7f43005b36FE5B09b"
MC3 = "0xcA11bde05977b3631167028862bE2a173976CA11"
USDC = "0xB6CEceAB302E2E4948951eE7843FC24E92933061"

MARKETS = [
    # sym, wrapper, marketId, oracle, feed proxy (BASE_FEED_1)
    ("wSPYx", "0xE7E553Cd128F0011777323A0b44a7b96EA1CB540",
     "0xdfd1a7454eb7ae5dbbd4399f35e0207255ab479b3ceaf42cd6ec5cf2cbb8ddcc",
     "0xB03Fa908cd4BaD0fa962929cdc53716Eff94b810", "0xFf1Ad069D1500970e5f0e5375b011C24EA819950"),
    ("wQQQx", "0x4C1AE29c159838fC1b224636E28E086EB69101f7",
     "0x0c852bb690ec939c27ca6771de584d47e97b47a4a988526a739821fc529da9c2",
     "0x110e7de022cb034d017806AA97d9B69B2023A61c", "0x70149e006a03dF3739B8C37E4d80145Dea4c09F6"),
    ("wNVDAx", "0xa8ddb5Cd96b5222AFe198316E9A57CAA642850D5",
     "0x0c19a193032b01e2ecee6a0a35e9be9a905a78c52f24a56c6a2f64bd2e0b5601",
     "0x787f5aCC336AFB68f72F125a5E20B0f0849E27dd", "0x761FE3B4C1043862bB0c53F5fAAe19F159F6b303"),
    ("wCRCLx", "0xb11134F14d5B94DB60d4599DfdC3bF1bbA2150e8",
     "0x22cc0f265a4a093b5c128dce91f5e339f4492740fde9ba8883998a6307b729ac",
     "0xd458331982c8B9396375da9181b2CA11461B1450", "0xbC0E9C5C5F51f93948e6A13d2bAD887BedD5d6Fa"),
    ("wGOOGLx", "0xf8c5308F80E459bb53d9EbE689854d9cBb2Caa6f",
     "0xeb1d5993406983798777f691ad975422e9ada82f85cc13a1c3d6584416933b5d",
     "0x40d4877fEDdc2bbAD31B1F5c33E724e33C5bc41B", "0x64B67C4C176E78064E0470a062C83c17AE0FA779"),
    ("wSPCXx", "0x8e2eeD8b8B5E13Ea7BF38e50d7821d2C57309072",
     "0x97ea32e1a52fc99d2a6beb5659ffccb38f5cfc14286de3ca90f09cdfb3814ccf",
     "0xdcBE41153A5105C6e5da97907cCc6fdb6EEEA7e1", "0x54494E6Fb9eF83C18df10326cDb5b046E3D54Bd0"),
    ("wAAPLx", "0x943BF64D566c32A2Bcd41AC92FB63C111cC9De8f",
     "0xcb1b79c79585050c0bec1b084f755d27dbe70dc7015a6f9b41191519f8026c61",
     "0x585Af97E05c0403a21B35664aE56Faa006F96A1C", "0x363875dAB2910D1d7677a944EFE1BF5Be0c37E13"),
    ("wTSLAx", "0xc3FdBe3A68EE5dE461D30415a8165cf9Aefe1171",
     "0x4c9f59cd117fa58cc1e708deee2dd9ef08bdb537f870b1e61e5cfa2419a11445",
     "0x6290DD1F38FEbAc7B85b9E317086E907303587c3", "0xf35fE36ad2A24e8197A048135b3d1787b5665AB9"),
]
NA = len(MARKETS)

# Rule parameters (seconds)
SHUT_MIN_AGE = 15 * 60
OPEN_MAX_AGE = 60 * 60       # rule B in the regular session (regime MARKET)
OFFHOURS_MAX_AGE = 60 * 60   # rule B in the extended and overnight sessions (--offhours-max-age-s)
FAILOPEN_AGE = 120 * 3600
MAX_ATTESTATION_AGE = 30 * 60
BLACKOUT_WINDOW = 15 * 60
BIG_GAP = 6 * 3600
SAMPLE_GAP = 10 * 60

REGIME_NAMES = ["UNKNOWN", "CLOSED", "OVERNIGHT", "EXTENDED", "MARKET"]
ORACLE_TYPES = ("Borrow", "WithdrawCollateral", "Liquidation")
NON_ORACLE_TYPES = ("Supply", "Withdraw", "Repay", "SupplyCollateral")

SEL = {
    "stateOf": "45b4903a", "blackoutUntil": "3731f40c", "regime": "1b05a660",
    "primaryCapNow": "4dbf530a", "isInMultiplierBlackout": "d6cdfc68", "assets": "f11b8188",
    "registeredCount": None,
    "getCurrentBlockTimestamp": "0f28c97d", "aggregate3": "82ad56cb",
    "getRoundData": "9a6fc8f5", "latestRound": "668a0f02", "aggregator": "245a7bfc",
    "latestRoundData": "feaf968c", "phaseId": "58303b10", "description": "7284e416",
    "decimals": "313ce567", "position": "93c52062", "idToMarketParams": "2c3c9157",
    "BASE_FEED_1": "f50a4718", "BASE_FEED_2": "dc53858c", "QUOTE_FEED_1": "56095e11",
    "QUOTE_FEED_2": "acfbd39e", "BASE_VAULT": "eaa2d7b4", "QUOTE_VAULT": "2e6f20a6",
    "SCALE_FACTOR": "ce4b5bbe",
}
TOPIC = {
    "0x570954540bed6b1304a87dfe815a5eda4a648f7097a16240dcd85c9b5fd42a43": "Borrow",
    "0xe80ebd7cc9223d7382aab2e0d1d6155c65651f83d53c8b9b06901d167e321142": "WithdrawCollateral",
    "0xa4946ede45d0c6f06a0f5ce92c9ad3b4751452d2fe0e25010783bcab57a67e41": "Liquidation",
    "0x52acb05cebbd3cd39715469f22afbf5a17496295ef3bc9bb5944056c63ccaa09": "Repay",
    "0xedf8870433c83823eb071d3df1caa8d008f12f6440918c20d75a3602cda30fe0": "Supply",
    "0xa56fc0ad5702ec05ce63666221f796fb62437c32db1aa1aa075fc6484cf58fbf": "Withdraw",
    "0xa3b9472a1399e17e123f3c2e6586c23e504184d504de59cdaa2b375e880c6184": "SupplyCollateral",
}


def log(*a):
    print("[%s]" % time.strftime("%H:%M:%S"), *a, file=sys.stderr, flush=True)


def iso(t):
    if t is None:
        return None
    return datetime.fromtimestamp(int(t), timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def et_label(t):
    # The whole window is after the 1 Nov 2026 DST change, so New York is UTC-5 throughout.
    d = datetime.fromtimestamp(int(t), timezone.utc) - timedelta(hours=5)
    return d.strftime("%a %Y-%m-%d %H:%M ET")


# --------------------------------------------------------------------------- abi


def w256(n):
    return int(n).to_bytes(32, "big")


def waddr(a):
    return bytes(12) + bytes.fromhex(a[2:])


def cd(name, *args):
    return bytes.fromhex(SEL[name]) + b"".join(args)


def words(b):
    return [int.from_bytes(b[i:i + 32], "big") for i in range(0, len(b) - len(b) % 32, 32)]


def s256(x):
    return x - (1 << 256) if x >= (1 << 255) else x


def addr_of(word):
    return "0x" + ("%064x" % word)[24:]


def enc_agg3(calls):
    tuples = []
    for target, data in calls:
        pad = (-len(data)) % 32
        tuples.append(waddr(target) + w256(1) + w256(0x60) + w256(len(data)) + data + bytes(pad))
    n = len(tuples)
    offs, cur = [], 32 * n
    for t in tuples:
        offs.append(cur)
        cur += len(t)
    body = w256(n) + b"".join(w256(o) for o in offs) + b"".join(tuples)
    return bytes.fromhex(SEL["aggregate3"]) + w256(0x20) + body


def dec_agg3(hexstr):
    b = bytes.fromhex(hexstr[2:])
    base = int.from_bytes(b[0:32], "big")
    n = int.from_bytes(b[base:base + 32], "big")
    out = []
    for i in range(n):
        toff = int.from_bytes(b[base + 32 + 32 * i: base + 64 + 32 * i], "big")
        tp = base + 32 + toff
        ok = int.from_bytes(b[tp:tp + 32], "big") != 0
        boff = int.from_bytes(b[tp + 32:tp + 64], "big")
        bp = tp + boff
        blen = int.from_bytes(b[bp:bp + 32], "big")
        out.append((ok, b[bp + 32:bp + 32 + blen]))
    return out


def dec_string(b):
    if len(b) < 64:
        return None
    off = int.from_bytes(b[0:32], "big")
    ln = int.from_bytes(b[off:off + 32], "big")
    return b[off + 32:off + 32 + ln].decode("utf-8", "replace")


# --------------------------------------------------------------------------- rpc


class RpcError(Exception):
    pass


class RPC:
    """JSON-RPC client: batches of <=10 (the node's limit), <= rps requests/s, retries."""

    def __init__(self, url, rps=4.0, workers=4, max_batch=10):
        self.url = url
        self.min_dt = 1.0 / rps
        self.max_batch = max_batch
        self.lock = threading.Lock()
        self.next_t = 0.0
        self.pool = ThreadPoolExecutor(workers)
        self.n_http = 0
        self.n_calls = 0

    def _throttle(self):
        with self.lock:
            now = time.monotonic()
            start = max(now, self.next_t)
            self.next_t = start + self.min_dt
        if start > now:
            time.sleep(start - now)

    def _post(self, payload):
        last = None
        for attempt in range(12):
            self._throttle()
            try:
                req = urllib.request.Request(
                    self.url, data=json.dumps(payload).encode(),
                    headers={"content-type": "application/json", "accept-encoding": "gzip",
                             "user-agent": "morpho-replay/1"})
                with urllib.request.urlopen(req, timeout=120) as r:
                    raw = r.read()
                    enc = r.headers.get("content-encoding")
                with self.lock:
                    self.n_http += 1
                return json.loads(gzip.decompress(raw) if enc == "gzip" else raw)
            except (urllib.error.URLError, OSError, ValueError) as e:
                last = e
                time.sleep(min(60.0, 1.0 * 2 ** attempt))
        raise RpcError("http failed after retries: %r" % (last,))

    def _batch_once(self, calls):
        results = [None] * len(calls)
        pending = list(range(len(calls)))
        for attempt in range(10):
            payload = [{"jsonrpc": "2.0", "id": i, "method": calls[i][0], "params": calls[i][1]}
                       for i in pending]
            data = self._post(payload)
            if isinstance(data, dict):
                time.sleep(min(60.0, 1.5 * 2 ** attempt))
                continue
            byid = {d.get("id"): d for d in data}
            still = []
            for i in pending:
                d = byid.get(i)
                if d is None:
                    still.append(i)
                elif "error" in d:
                    msg = str(d["error"].get("message", ""))
                    if "revert" in msg.lower() or d["error"].get("code") == 3:
                        results[i] = {"__error__": msg}
                    else:
                        still.append(i)
                else:
                    results[i] = d.get("result")
            pending = still
            if not pending:
                with self.lock:
                    self.n_calls += len(calls)
                return results
            time.sleep(min(60.0, 1.5 * 2 ** attempt))
        raise RpcError("calls kept failing: %r" % ([calls[i] for i in pending][:2],))

    def batch(self, calls):
        chunks = [calls[i:i + self.max_batch] for i in range(0, len(calls), self.max_batch)]
        out = []
        for res in self.pool.map(self._batch_once, chunks):
            out.extend(res)
        return out

    def call(self, method, params):
        return self.batch([(method, params)])[0]


def eth_call_req(to, data, block):
    return ("eth_call", [{"to": to, "data": "0x" + data.hex()}, hex(block)])


# --------------------------------------------------------------------------- cache


class Cache:
    def __init__(self, root):
        self.root = root
        os.makedirs(root, exist_ok=True)

    def path(self, name):
        p = os.path.join(self.root, name)
        os.makedirs(os.path.dirname(p), exist_ok=True)
        return p

    def load(self, name, default=None):
        p = self.path(name)
        if not os.path.exists(p):
            return default
        with open(p) as f:
            return json.load(f)

    def save(self, name, obj):
        p = self.path(name)
        tmp = p + ".tmp"
        with open(tmp, "w") as f:
            json.dump(obj, f, separators=(",", ":"))
        os.replace(tmp, p)


# --------------------------------------------------------------------------- morpho api


def gql(query):
    body = json.dumps({"query": query}).encode()
    last = None
    for attempt in range(8):
        try:
            req = urllib.request.Request(MORPHO_API, data=body, headers={
                "content-type": "application/json", "user-agent": "morpho-replay/1"})
            with urllib.request.urlopen(req, timeout=120) as r:
                d = json.loads(r.read())
            if "errors" in d and not d.get("data"):
                raise RuntimeError(str(d["errors"])[:500])
            return d["data"]
        except Exception as e:  # noqa: BLE001
            last = e
            time.sleep(min(60.0, 2.0 * 2 ** attempt))
    raise RuntimeError("morpho api failed: %r" % (last,))


# --------------------------------------------------------------------------- stages


def stage_meta(rpc, cache, refresh_head, to_block_arg):
    meta = cache.load("meta.json")
    if meta is None or refresh_head or (to_block_arg and meta["to_block"] != to_block_arg):
        if to_block_arg:
            to_block = to_block_arg
        else:
            to_block = int(rpc.call("eth_blockNumber", []), 16) - 10
        blk = rpc.call("eth_getBlockByNumber", [hex(to_block), False])
        to_ts = int(blk["timestamp"], 16)
        old = meta or {}
        meta = {"to_block": to_block, "to_ts": to_ts, "pinned_at": iso(time.time())}
        if "markets" in old:
            meta["markets"] = old["markets"]
        log("pinned head", to_block, iso(to_ts))
    if "markets" not in meta:
        keys = ",".join('"%s"' % m[2] for m in MARKETS)
        d = gql("{ markets(first: 50, where:{uniqueKey_in:[%s], chainId_in:[%d]}) { items { marketId "
                "creationTimestamp creationBlockNumber lltv collateralAsset{symbol decimals address} "
                "loanAsset{symbol decimals address} oracle{address} } } }" % (keys, CHAIN_ID))
        info = {it["marketId"].lower(): it for it in d["markets"]["items"]}
        meta["markets"] = {}
        for sym, wrapper, mid, oracle, feed in MARKETS:
            it = info[mid.lower()]
            meta["markets"][sym] = {
                "creation_ts": int(it["creationTimestamp"]),
                "creation_block": int(it["creationBlockNumber"]),
                "api": it,
            }
    # on-chain configuration at the pinned head (verifies the table we were given)
    if meta.get("onchain_at") != meta["to_block"]:
        calls = []
        for sym, wrapper, mid, oracle, feed in MARKETS:
            calls += [(MORPHO, cd("idToMarketParams", bytes.fromhex(mid[2:])))]
            for f in ("BASE_FEED_1", "BASE_FEED_2", "QUOTE_FEED_1", "QUOTE_FEED_2", "BASE_VAULT",
                      "QUOTE_VAULT", "SCALE_FACTOR"):
                calls.append((oracle, cd(f)))
            for f in ("aggregator", "phaseId", "latestRound", "description", "decimals"):
                calls.append((feed, cd(f)))
            calls.append((CLOCK, cd("assets", waddr(wrapper))))
        res = dec_agg3(rpc.call(*eth_call_req(MC3, enc_agg3(calls), meta["to_block"])))
        per = len(res) // NA
        meta["onchain"] = {}
        for i, (sym, wrapper, mid, oracle, feed) in enumerate(MARKETS):
            r = res[i * per:(i + 1) * per]
            mp = words(r[0][1])
            o = [addr_of(words(r[k][1])[0]) for k in range(1, 7)]
            sf = words(r[7][1])[0]
            agg = addr_of(words(r[8][1])[0])
            phase = words(r[9][1])[0]
            lr = words(r[10][1])[0]
            desc = dec_string(r[11][1])
            dec = words(r[12][1])[0]
            a = words(r[13][1])
            meta["onchain"][sym] = {
                "marketParams": {"loanToken": addr_of(mp[0]), "collateralToken": addr_of(mp[1]),
                                 "oracle": addr_of(mp[2]), "irm": addr_of(mp[3]), "lltv": str(mp[4])},
                "oracle": {"BASE_FEED_1": o[0], "BASE_FEED_2": o[1], "QUOTE_FEED_1": o[2],
                           "QUOTE_FEED_2": o[3], "BASE_VAULT": o[4], "QUOTE_VAULT": o[5],
                           "SCALE_FACTOR": str(sf)},
                "feed": {"proxy": feed, "aggregator": agg, "phaseId": phase,
                         "latestRound": str(lr), "aggLatestRound": lr & ((1 << 64) - 1),
                         "description": desc, "decimals": dec},
                "clockAsset": {"raw": addr_of(a[0]), "mic": bytes.fromhex("%064x" % a[1])[:4].decode(
                    "latin-1"), "hoursMode": a[2], "registered": bool(a[3])},
            }
            chk = meta["onchain"][sym]
            problems = []
            if chk["marketParams"]["oracle"].lower() != oracle.lower():
                problems.append("oracle mismatch")
            if chk["marketParams"]["collateralToken"].lower() != wrapper.lower():
                problems.append("collateral mismatch")
            if chk["marketParams"]["loanToken"].lower() != USDC.lower():
                problems.append("loan token mismatch")
            if chk["oracle"]["BASE_FEED_1"].lower() != feed.lower():
                problems.append("BASE_FEED_1 mismatch")
            if any(int(x, 16) for x in (o[1], o[2], o[3], o[4], o[5])):
                problems.append("oracle has extra feeds/vaults")
            chk["problems"] = problems
        meta["onchain_at"] = meta["to_block"]
    cache.save("meta.json", meta)
    return meta


def stage_rounds(rpc, cache, meta):
    out = {}
    for sym, wrapper, mid, oracle, feed in MARKETS:
        fi = meta["onchain"][sym]["feed"]
        name = "rounds/%s.json" % sym
        c = cache.load(name) or {"aggregator": fi["aggregator"], "phaseId": fi["phaseId"], "rounds": []}
        if c["aggregator"] != fi["aggregator"]:
            c = {"aggregator": fi["aggregator"], "phaseId": fi["phaseId"], "rounds": []}
        have = c["rounds"][-1][0] if c["rounds"] else 0
        latest = fi["aggLatestRound"]
        if latest > have:
            log("rounds", sym, "fetching", have + 1, "..", latest)
            ids = list(range(have + 1, latest + 1))
            per_call = 300
            reqs = []
            for i in range(0, len(ids), per_call):
                chunk = ids[i:i + per_call]
                calls = [(feed, cd("getRoundData", w256((fi["phaseId"] << 64) | r))) for r in chunk]
                reqs.append(eth_call_req(MC3, enc_agg3(calls), meta["to_block"]))
            res = rpc.batch(reqs)
            new = []
            for i, hx in enumerate(res):
                if isinstance(hx, dict):
                    raise RpcError("getRoundData multicall failed: %s" % hx)
                for j, (ok, b) in enumerate(dec_agg3(hx)):
                    rid = ids[i * per_call + j]
                    if not ok or len(b) < 160:
                        continue
                    ww = words(b)
                    if ww[3] == 0:
                        continue
                    new.append([rid, s256(ww[1]), ww[2], ww[3]])
            c["rounds"].extend(new)
            c["rounds"].sort()
            cache.save(name, c)
        out[sym] = c
    return out


GRID_CHUNK = 1000  # samples per cache file


def grid_calls():
    calls = [(MC3, cd("getCurrentBlockTimestamp"))]
    for sym, wrapper, *_ in MARKETS:
        calls.append((CLOCK, cd("stateOf", waddr(wrapper))))
        calls.append((CLOCK, cd("blackoutUntil", waddr(wrapper))))
    return enc_agg3(calls)


def dec_grid(hx):
    r = dec_agg3(hx)
    ts = words(r[0][1])[0]
    assets = []
    for i in range(NA):
        st = words(r[1 + 2 * i][1])
        bu = words(r[2 + 2 * i][1])[0]
        assets.append([st[0], st[1], st[2], st[3], st[4], st[5], bu])
    return [ts, assets]


def stage_grid(rpc, cache, meta, G):
    start = min(m["creation_block"] for m in meta["markets"].values())
    origin = (start // G) * G
    blocks = list(range(origin, meta["to_block"] + 1, G))
    if blocks[-1] != meta["to_block"]:
        blocks.append(meta["to_block"])
    data = {"__calldata__": grid_calls()}
    rows = {}
    chunks = defaultdict(list)
    for b in blocks:
        chunks[(b - origin) // (G * GRID_CHUNK)].append(b)
    todo_total = 0
    for k, bl in sorted(chunks.items()):
        name = "grid/g%d/%d.json" % (G, origin + k * G * GRID_CHUNK)
        c = {int(x): v for x, v in (cache.load(name) or {}).items()}
        missing = [b for b in bl if b not in c]
        if missing:
            todo_total += len(missing)
            log("grid chunk", k, "of", len(chunks) - 1, "fetching", len(missing), "samples")
            res = rpc.batch([eth_call_req(MC3, data["__calldata__"], b) for b in missing])
            for b, hx in zip(missing, res):
                if isinstance(hx, dict):
                    raise RpcError("grid call failed at %d: %s" % (b, hx))
                c[b] = dec_grid(hx)
            cache.save(name, {str(b): v for b, v in c.items()})
        for b in bl:
            rows[b] = c[b]
    log("grid ready:", len(rows), "samples, fetched", todo_total)
    return [(b, rows[b][0], rows[b][1]) for b in sorted(rows)]


def stage_complete(rpc, cache, grid, max_rounds=15):
    """Make the sampled clock history complete. A grid sample shows only the latest attestation,
    so an attestation that was overwritten before the next sample would be invisible. Every
    grid interval whose observedAt changed is therefore re-probed just before (<= 5 s) the
    attestation it ends on; a probe that reveals an older, unseen attestation is inserted
    and its own interval is checked the same way, until every change is bracketed tightly."""
    extra = {int(k): v for k, v in (cache.load("grid_extra.json") or {}).items()}
    cdata = grid_calls()
    base = {b: [ts, assets] for b, ts, assets in grid}
    total_new = 0
    for rnd in range(max_rounds):
        rows = dict(base)
        rows.update(extra)
        bl = sorted(rows)
        targets = set()
        for k in range(1, len(bl)):
            L, Rb = bl[k - 1], bl[k]
            if Rb - L <= 1:
                continue
            tl, al = rows[L]
            tr, ar = rows[Rb]
            news = sorted({ar[i][3] for i in range(NA) if ar[i][3] != al[i][3] and ar[i][3] > tl})
            for a in news:
                if tl >= a - 5:
                    continue
                est = L + int(round((a - 2 - tl) * (Rb - L) / float(max(tr - tl, 1))))
                est = min(max(est, L + 1), Rb - 1)
                targets.add(est)
        targets -= set(rows)
        if not targets:
            break
        log("complete: round %d, %d probes" % (rnd, len(targets)))
        tl_ = sorted(targets)
        for i in range(0, len(tl_), 2000):
            part = tl_[i:i + 2000]
            res = rpc.batch([eth_call_req(MC3, cdata, b) for b in part])
            for b, hx in zip(part, res):
                if isinstance(hx, dict):
                    raise RpcError("complete probe failed at %d: %s" % (b, hx))
                extra[b] = dec_grid(hx)
            cache.save("grid_extra.json", {str(b): v for b, v in extra.items()})
        total_new += len(targets)
    rows = dict(base)
    rows.update(extra)
    # count attestations that only the extra probes revealed
    seen_grid = [set(a[i][3] for a in (v[1] for v in base.values())) for i in range(NA)]
    seen_all = [set(a[i][3] for a in (v[1] for v in rows.values())) for i in range(NA)]
    hidden = {MARKETS[i][0]: len(seen_all[i] - seen_grid[i]) for i in range(NA)}
    log("complete: %d extra samples (%d this run); attestations only seen by extra probes: %s"
        % (len(extra), total_new, hidden))
    return [(b, rows[b][0], rows[b][1]) for b in sorted(rows)], {"extra_samples": len(extra),
                                                                 "hidden_attestations_found": hidden}


# full probe at one block, using the clock's own view functions


def probe_calls():
    calls = [(MC3, cd("getCurrentBlockTimestamp"))]
    for sym, wrapper, mid, oracle, feed in MARKETS:
        for f in ("regime", "primaryCapNow", "isInMultiplierBlackout", "stateOf", "blackoutUntil"):
            calls.append((CLOCK, cd(f, waddr(wrapper))))
    for sym, wrapper, mid, oracle, feed in MARKETS:
        calls.append((feed, cd("latestRoundData")))
    return enc_agg3(calls)


def dec_probe(hx):
    r = dec_agg3(hx)
    ts = words(r[0][1])[0]
    assets = []
    for i in range(NA):
        base = 1 + 5 * i
        reg = words(r[base][1])[0]
        cap = words(r[base + 1][1])[0]
        bo = words(r[base + 2][1])[0]
        st = words(r[base + 3][1])
        bu = words(r[base + 4][1])[0]
        assets.append([reg, cap, bo, st[0], st[1], st[2], st[3], st[4], st[5], bu])
    feeds = []
    for i in range(NA):
        ok, b = r[1 + 5 * NA + i]
        ww = words(b) if ok else [0] * 5
        feeds.append([ww[0] & ((1 << 64) - 1), s256(ww[1]), ww[2], ww[3]])
    return {"ts": ts, "a": assets, "f": feeds}


class Prober:
    def __init__(self, rpc, cache):
        self.rpc = rpc
        self.cache = cache
        self.data = {int(k): v for k, v in (cache.load("probes.json") or {}).items()}
        self.cd = probe_calls()
        self.dirty = 0

    def get(self, blocks):
        blocks = sorted(set(blocks))
        missing = [b for b in blocks if b not in self.data]
        for i in range(0, len(missing), 200):
            part = missing[i:i + 200]
            res = self.rpc.batch([eth_call_req(MC3, self.cd, b) for b in part])
            for b, hx in zip(part, res):
                if isinstance(hx, dict):
                    raise RpcError("probe failed at %d: %s" % (b, hx))
                self.data[b] = dec_probe(hx)
            self.dirty += len(part)
            if self.dirty >= 200:
                self.flush()
        return {b: self.data[b] for b in blocks}

    def flush(self):
        self.cache.save("probes.json", {str(k): v for k, v in self.data.items()})
        self.dirty = 0


# --------------------------------------------------------------------------- clock model


def cls_from_state(ts, regime_s, cap, observed, halted):
    """Replicates MarketClock.regime()/primaryCapNow() from stored state at time ts."""
    if observed == 0 or ts > observed + MAX_ATTESTATION_AGE or regime_s == 0:
        return "U"
    if regime_s == 1 or cap == 0 or halted:
        return "S"
    return "O"


def cls_from_probe(p, i):
    reg, cap, bo, rs, cs, nx, ob, nonce, halted, bu = p["a"][i]
    if reg == 0:
        return "U"
    if reg == 1 or cap == 0 or halted:
        return "S"
    return "O"


def grid_cls(row, i):
    b, ts, assets = row
    rs, cap, nx, ob, nonce, halted, bu = assets[i]
    return cls_from_state(ts, rs, cap, ob, halted)


def stage_refine(prober, grid):
    """For every pair of consecutive grid samples whose derived class differs, binary-search
    (with the contract's own view functions) for the first block showing the later class."""
    searches = []  # [asset, lo_block, hi_block, target_cls]
    for i in range(NA):
        for k in range(1, len(grid)):
            c0, c1 = grid_cls(grid[k - 1], i), grid_cls(grid[k], i)
            if c0 != c1:
                searches.append([i, grid[k - 1][0], grid[k][0], c1, c0])
    log("refine: %d class transitions to binary-search" % len(searches))
    # verify endpoints with real view functions
    ends = prober.get([s[1] for s in searches] + [s[2] for s in searches])
    bad_end = []
    for s in searches:
        i, lo, hi, tgt, src = s
        if cls_from_probe(ends[hi], i) != tgt or cls_from_probe(ends[lo], i) != src:
            bad_end.append((MARKETS[i][0], lo, hi, src, tgt, cls_from_probe(ends[lo], i),
                            cls_from_probe(ends[hi], i)))
    active = list(searches)
    while True:
        need = [(s[1] + s[2]) // 2 for s in active if s[2] - s[1] > 1]
        if not need:
            break
        got = prober.get(need)
        for s in active:
            if s[2] - s[1] > 1:
                mid = (s[1] + s[2]) // 2
                if cls_from_probe(got[mid], s[0]) == s[3]:
                    s[2] = mid
                else:
                    s[1] = mid
    prober.flush()
    found = {}
    for s in searches:
        i, lo, hi, tgt, src = s
        p = prober.data[hi]
        found.setdefault(i, []).append({"block": hi, "ts": p["ts"], "from": src, "to": tgt,
                                        "observedAt": p["a"][i][6],
                                        "regime": p["a"][i][3], "cap": p["a"][i][4],
                                        "halted": p["a"][i][8]})
    return found, bad_end


def build_segments(grid, transitions, i, t_end):
    """Piecewise-constant class timeline [(start, end, cls)] for asset i."""
    tr = sorted(transitions.get(i, []), key=lambda x: x["ts"])
    segs = []
    cur = grid_cls(grid[0], i)
    cur_start = grid[0][1]
    for t in tr:
        if t["to"] == cur:
            continue
        if t["ts"] > cur_start:
            segs.append([cur_start, t["ts"], cur])
        cur, cur_start = t["to"], t["ts"]
    segs.append([cur_start, t_end, cur])
    # merge
    out = []
    for s in segs:
        if out and out[-1][2] == s[2] and out[-1][1] == s[0]:
            out[-1][1] = s[1]
        elif s[1] > s[0]:
            out.append(list(s))
    return out


def seg_at(segs, starts, t):
    j = bisect.bisect_right(starts, t) - 1
    if j < 0:
        return "U"
    return segs[j][2] if t < segs[j][1] else "U"


def attestations(grid, i):
    """Distinct attestations seen on the grid for asset i: observedAt -> state."""
    att = {}
    for b, ts, assets in grid:
        rs, cap, nx, ob, nonce, halted, bu = assets[i]
        if ob and ob not in att:
            att[ob] = {"observedAt": ob, "regime": rs, "cap": cap, "nextAt": nx, "nonce": nonce,
                       "halted": halted, "first_seen_block": b}
    return [att[k] for k in sorted(att)]


def blackouts(grid, i):
    seen = set()
    out = []
    for b, ts, assets in grid:
        bu = assets[i][6]
        if bu and bu not in seen:
            seen.add(bu)
            out.append([bu - BLACKOUT_WINDOW, bu])
    return sorted(out)


# --------------------------------------------------------------------------- guard model


def regime_changes(grid, i):
    """(ts, stored regime) at each grid sample where asset i's stored regime differs from the
    sample before. Used only to tell the regular session (MARKET) from the others inside an
    open segment, so a change is placed to the grid step (about 100 s)."""
    out = []
    for b, ts, assets in grid:
        rs = assets[i][0]
        if not out or out[-1][1] != rs:
            out.append((ts, rs))
    return out


def guard_intervals(U, segs, bos, t0, t1, reg=None):
    """Elementary intervals [a, b) in [t0, t1) with the set of active rules."""
    starts = [s[0] for s in segs]
    pts = {t0, t1}
    reg_t = [x[0] for x in reg] if reg else []
    for p in reg_t:
        if t0 < p < t1:
            pts.add(p)
    lo = bisect.bisect_right(U, t0) - 1
    for k in range(max(lo, 0), len(U)):
        u = U[k]
        if u > t1:
            break
        for p in (u, u + SHUT_MIN_AGE, u + OPEN_MAX_AGE, u + OFFHOURS_MAX_AGE, u + FAILOPEN_AGE + 1):
            if t0 < p < t1:
                pts.add(p)
    for s in segs:
        for p in (s[0], s[1]):
            if t0 < p < t1:
                pts.add(p)
    for a, b in bos:
        for p in (a, b):
            if t0 < p < t1:
                pts.add(p)
    pts = sorted(pts)
    out = []
    for a, b in zip(pts, pts[1:]):
        k = bisect.bisect_right(U, a) - 1
        age = a - U[k] if k >= 0 else None
        c = seg_at(segs, starts, a)
        rules = ""
        if age is not None and age <= FAILOPEN_AGE and c != "U":
            if c == "S" and age >= SHUT_MIN_AGE:
                rules += "A"
            if c == "O":
                lim = OPEN_MAX_AGE
                if reg:
                    j = bisect.bisect_right(reg_t, a) - 1
                    lim = OPEN_MAX_AGE if (j >= 0 and reg[j][1] == 4) else OFFHOURS_MAX_AGE
                if lim and age >= lim:
                    rules += "B"
            if any(x <= a < y for x, y in bos):
                rules += "C"
        if rules:
            if out and out[-1][2] == rules and out[-1][1] == a:
                out[-1][1] = b
            else:
                out.append([a, b, rules])
    return out


def merge_guard(elem):
    merged = []
    for a, b, r in elem:
        if merged and merged[-1]["end"] == a:
            m = merged[-1]
            m["end"] = b
        else:
            m = {"start": a, "end": b, "by_rule_s": Counter()}
            merged.append(m)
        m["by_rule_s"][r] += b - a
    return merged


def in_intervals(starts, ivs, t):
    j = bisect.bisect_right(starts, t) - 1
    if j >= 0 and ivs[j]["start"] <= t < ivs[j]["end"]:
        return ivs[j]
    return None


# --------------------------------------------------------------------------- block <-> time


class BlockTime:
    def __init__(self, grid):
        self.b = [g[0] for g in grid]
        self.t = [g[1] for g in grid]

    def block_at(self, ts):
        j = bisect.bisect_right(self.t, ts) - 1
        if j < 0:
            return self.b[0]
        if j >= len(self.t) - 1:
            return self.b[-1]
        t0, t1, b0, b1 = self.t[j], self.t[j + 1], self.b[j], self.b[j + 1]
        if t1 == t0:
            return b0
        return b0 + int(round((ts - t0) * (b1 - b0) / (t1 - t0)))


# --------------------------------------------------------------------------- morpho txs


TX_FIELDS = ("txHash timestamp type blockNumber logIndex user { address } data { __typename "
             "... on MarketTransactionTransferData { assets shares } "
             "... on MarketTransactionCollateralTransferData { assets } "
             "... on MarketTransactionLiquidationData { seizedAssets repaidAssets repaidShares "
             "badDebtAssets badDebtShares liquidator } }")


def stage_txs(cache, meta):
    out = {}
    for sym, wrapper, mid, oracle, feed in MARKETS:
        name = "txs/%s.json" % sym
        c = cache.load(name)
        if c and c.get("to_ts", 0) >= meta["to_ts"]:
            out[sym] = [t for t in c["items"] if t["timestamp"] <= meta["to_ts"]]
            continue
        items = c["items"] if c else []
        seen = {(t["txHash"], t["logIndex"], t["type"]) for t in items}
        cursor = max([t["timestamp"] for t in items], default=0)
        while True:
            d = gql('{ marketTransactions(first: 1000, orderBy: Timestamp, orderDirection: Asc, '
                    'where: { marketUniqueKey_in: ["%s"], chainId_in: [%d], timestamp_gte: %d }) '
                    '{ items { %s } pageInfo { count countTotal } } }' % (mid, CHAIN_ID, cursor, TX_FIELDS))
            page = d["marketTransactions"]["items"]
            added = 0
            for t in page:
                key = (t["txHash"], t["logIndex"], t["type"])
                if key in seen:
                    continue
                seen.add(key)
                items.append(t)
                added += 1
            if not page:
                break
            new_cursor = max(t["timestamp"] for t in page)
            if len(page) < 1000:
                break
            if new_cursor == cursor and added == 0:
                raise RuntimeError("pagination stuck at %d for %s" % (cursor, sym))
            cursor = new_cursor
        items.sort(key=lambda t: (t["timestamp"], t["blockNumber"], t["logIndex"]))
        log("txs", sym, len(items))
        cache.save(name, {"to_ts": int(time.time()), "items": items})
        out[sym] = [t for t in items if t["timestamp"] <= meta["to_ts"]]
    return out


LOG_SPAN = 100       # rpc.xlayer.tech caps eth_getLogs at 100 blocks
LOG_FILE_SPAN = 100_000  # blocks per cache file


def stage_chain_txs(rpc, cache, meta):
    """Every Morpho event for the 8 markets, read from chain logs (the source of truth).

    The Morpho API's marketTransactions list was found incomplete: for wSPYx it ended on
    8 Dec 05:12 UTC although the market kept trading. Rows come back in the same shape as
    the API rows so the analysis is unchanged."""
    ids = {m[2].lower(): m[0] for m in MARKETS}
    start = min(v["creation_block"] for v in meta["markets"].values())
    end = meta["to_block"]
    topic0 = list(TOPIC.keys())
    out = defaultdict(list)
    f0 = start - start % LOG_FILE_SPAN
    for fb in range(f0, end + 1, LOG_FILE_SPAN):
        lo, hi = max(fb, start), min(fb + LOG_FILE_SPAN - 1, end)
        name = "chainlogs/%d.json" % fb
        c = cache.load(name)
        if not (c and c["lo"] <= lo and c["hi"] >= hi):
            calls = [("eth_getLogs", [{"address": MORPHO, "fromBlock": hex(b),
                                       "toBlock": hex(min(b + LOG_SPAN - 1, hi)),
                                       "topics": [topic0, list(ids.keys())]}])
                     for b in range(lo, hi + 1, LOG_SPAN)]
            res = rpc.batch(calls)
            logs = []
            for r in res:
                if r is None or isinstance(r, dict):
                    raise RpcError("getLogs failed in %d-%d: %r" % (lo, hi, r))
                logs.extend(r)
            c = {"lo": lo, "hi": hi, "logs": logs}
            cache.save(name, c)
            log("chainlogs", lo, hi, len(logs))
        for lg in c["logs"]:
            if lg.get("removed"):
                continue
            ev = decode_morpho_log(lg)
            if ev is None or ev["id"] not in ids:
                continue
            k = ev["kind"]
            if k in ("Borrow", "Withdraw", "Supply", "Repay"):
                data = {"assets": ev["assets"], "shares": ev["shares"]}
            elif k in ("SupplyCollateral", "WithdrawCollateral"):
                data = {"assets": ev["assets"]}
            else:
                data = {"seizedAssets": ev["seizedAssets"], "repaidAssets": ev["repaidAssets"],
                        "repaidShares": ev["repaidShares"], "badDebtAssets": ev["badDebtAssets"],
                        "badDebtShares": ev["badDebtShares"], "liquidator": ev["caller"]}
            out[ids[ev["id"]]].append({
                "txHash": lg["transactionHash"], "timestamp": int(lg["blockTimestamp"], 16),
                "type": k, "blockNumber": int(lg["blockNumber"], 16), "logIndex": ev["logIndex"],
                "user": {"address": ev["onBehalf"]}, "data": data})
    for sym in out:
        out[sym].sort(key=lambda t: (t["blockNumber"], t["logIndex"]))
    return {m[0]: [t for t in out[m[0]] if t["timestamp"] <= meta["to_ts"]] for m in MARKETS}


def compare_tx_sources(chain, api):
    """Per market: rows the API has that the chain doesn't, and the reverse."""
    rep = {}
    for sym, *_ in MARKETS:
        ck = {(t["txHash"].lower(), t["type"], int(t["data"].get("assets") or t["data"].get("repaidAssets") or 0))
              for t in chain[sym]}
        ak = {(t["txHash"].lower(), t["type"], int((t["data"] or {}).get("assets") or
                                                   (t["data"] or {}).get("repaidAssets") or 0))
              for t in api.get(sym, [])}
        only_chain = ck - ak
        rep[sym] = {"chain_rows": len(chain[sym]), "api_rows": len(api.get(sym, [])),
                    "only_on_chain": len(only_chain), "only_in_api": len(ak - ck),
                    "api_last_utc": iso(max(t["timestamp"] for t in api[sym])) if api.get(sym) else None,
                    "only_on_chain_by_type": dict(Counter(k[1] for k in only_chain))}
    return rep


def decode_morpho_log(lg):
    topics = lg["topics"]
    kind = TOPIC.get(topics[0].lower())
    if kind is None or lg["address"].lower() != MORPHO.lower():
        return None
    data = bytes.fromhex(lg["data"][2:])
    ww = words(data)
    t = [int(x, 16) for x in topics]
    r = {"kind": kind, "id": "0x%064x" % t[1], "logIndex": int(lg["logIndex"], 16)}
    if kind in ("Borrow", "Withdraw"):
        r.update(caller=addr_of(ww[0]), onBehalf=addr_of(t[2]), receiver=addr_of(t[3]),
                 assets=ww[1], shares=ww[2])
    elif kind == "WithdrawCollateral":
        r.update(caller=addr_of(ww[0]), onBehalf=addr_of(t[2]), receiver=addr_of(t[3]), assets=ww[1])
    elif kind in ("Supply", "Repay"):
        r.update(caller=addr_of(t[2]), onBehalf=addr_of(t[3]), assets=ww[0], shares=ww[1])
    elif kind == "SupplyCollateral":
        r.update(caller=addr_of(t[2]), onBehalf=addr_of(t[3]), assets=ww[0])
    elif kind == "Liquidation":
        r.update(caller=addr_of(t[2]), onBehalf=addr_of(t[3]), repaidAssets=ww[0],
                 repaidShares=ww[1], seizedAssets=ww[2], badDebtAssets=ww[3], badDebtShares=ww[4])
    return r


def stage_receipts(rpc, cache, hashes):
    c = cache.load("receipts.json") or {}
    missing = sorted({h for h in hashes if h not in c})
    if missing:
        log("receipts: fetching", len(missing))
        res = rpc.batch([("eth_getTransactionReceipt", [h]) for h in missing])
        for h, r in zip(missing, res):
            if not r or isinstance(r, dict) and "__error__" in r:
                continue
            logs = [decode_morpho_log(lg) for lg in r["logs"]]
            c[h] = {"from": r["from"], "to": r.get("to"), "status": r["status"],
                    "blockNumber": int(r["blockNumber"], 16),
                    "morpho_logs": [x for x in logs if x]}
        cache.save("receipts.json", c)
    return c


def stage_positions(rpc, cache, wants):
    """wants: list of (marketId, user, block) -> (supplyShares, borrowShares, collateral)."""
    c = cache.load("positions.json") or {}
    keyf = lambda m, u, b: "%s|%s|%d" % (m.lower(), u.lower(), b)  # noqa: E731
    missing = sorted({(m, u, b) for m, u, b in wants if keyf(m, u, b) not in c}, key=lambda x: x[2])
    if missing:
        log("positions: fetching", len(missing))
        res = rpc.batch([eth_call_req(MORPHO, cd("position", bytes.fromhex(m[2:]), waddr(u)), b)
                         for m, u, b in missing])
        for (m, u, b), hx in zip(missing, res):
            if isinstance(hx, dict):
                continue
            ww = words(bytes.fromhex(hx[2:]))
            c[keyf(m, u, b)] = [str(ww[0]), ww[1], ww[2]]
        cache.save("positions.json", c)
    return lambda m, u, b: c.get(keyf(m, u, b))


# --------------------------------------------------------------------------- analysis


def price_at(rounds_U, rounds_ans, t):
    k = bisect.bisect_right(rounds_U, t) - 1
    return rounds_ans[k] if k >= 0 else None


def hours(s):
    return round(s / 3600.0, 4)


def analyse(args, rpc, cache, meta, rounds, grid, transitions, bad_end, prober, txs):
    t_end = meta["to_ts"]
    bt = BlockTime(grid)
    result = {"markets": {}}
    sample_requests = []  # (sym, gap_idx, label, ts)
    per_market_ctx = {}

    for i, (sym, wrapper, mid, oracle, feed) in enumerate(MARKETS):
        mk = meta["markets"][sym]
        t0 = mk["creation_ts"]
        R = rounds[sym]["rounds"]
        U = [r[3] for r in R]
        ANS = [r[1] for r in R]
        segs = build_segments(grid, transitions, i, t_end + 1)
        bos = blackouts(grid, i)
        # gaps that overlap the period [t0, t_end]
        k0 = max(bisect.bisect_right(U, t0) - 1, 0)
        gaps = []
        for k in range(k0, len(R)):
            a = U[k]
            b = U[k + 1] if k + 1 < len(R) else None
            if a > t_end:
                break
            end = b if (b is not None and b <= t_end) else t_end
            ongoing = b is None or b > t_end
            gaps.append({"k": k, "start": a, "end": end, "len": end - a, "ongoing": ongoing,
                         "ans_before": ANS[k], "ans_after": (ANS[k + 1] if not ongoing else None),
                         "round_before": R[k][0], "round_after": (R[k + 1][0] if not ongoing else None)})
        for gi, g in enumerate(gaps):
            if g["len"] >= SAMPLE_GAP:
                pts = [("start+15m", g["start"] + 15 * 60), ("mid", (g["start"] + g["end"]) // 2),
                       ("end-60s", g["end"] - 60)]
                for lab, ts in pts:
                    if g["start"] < ts < g["end"] and ts >= t0:
                        sample_requests.append((sym, gi, lab, ts))
        per_market_ctx[sym] = dict(i=i, t0=t0, R=R, U=U, ANS=ANS, segs=segs, bos=bos, gaps=gaps)

    # direct clock samples inside gaps (the contract's own views, archive eth_call)
    blocks = {}
    for sym, gi, lab, ts in sample_requests:
        if not args.no_gap_samples:
            blocks[(sym, gi, lab)] = bt.block_at(ts)
    log("gap samples: %d points" % len(blocks))
    got = prober.get(list(blocks.values()))
    prober.flush()

    all_refused = []
    for sym, wrapper, mid, oracle, feed in MARKETS:
        ctx = per_market_ctx[sym]
        i, t0, R, U, ANS, segs, bos, gaps = (ctx[x] for x in ("i", "t0", "R", "U", "ANS", "segs",
                                                               "bos", "gaps"))
        starts = [s[0] for s in segs]
        cls_at = lambda t: seg_at(segs, starts, t)  # noqa: E731

        # ---- clock segments inside the period
        segs_p = [[max(a, t0), min(b, t_end), c] for a, b, c in segs if b > t0 and a < t_end]
        cls_time = Counter()
        for a, b, c in segs_p:
            cls_time[c] += b - a
        shut_runs = [s for s in segs_p if s[2] == "S"]
        unknown_runs = [s for s in segs_p if s[2] == "U"]
        att = attestations(grid, i)
        first_att = att[0]["observedAt"] if att else None

        # ---- gap samples
        samples_by_gap = defaultdict(list)
        mismatch = 0
        feed_mismatch = 0
        nsamp = 0
        for (s2, gi, lab), blk in blocks.items():
            if s2 != sym:
                continue
            p = got[blk]
            reg, cap, bo, rs, cs, nx, ob, nonce, halted, bu = p["a"][i]
            fr = p["f"][i]
            c = cls_from_probe(p, i)
            model = cls_at(p["ts"])
            nsamp += 1
            if c != model:
                mismatch += 1
            g = gaps[gi]
            if fr[3] != g["start"]:
                feed_mismatch += 1
            samples_by_gap[gi].append({
                "label": lab, "block": blk, "ts": p["ts"], "utc": iso(p["ts"]),
                "regime": REGIME_NAMES[reg] if reg < 5 else reg, "primaryCapNow": str(cap),
                "halted": bool(halted), "blackout": bool(bo), "clock": {"U": "UNKNOWN", "S": "shut",
                                                                         "O": "open"}[c],
                "feed_updatedAt": fr[3], "feed_age_s": p["ts"] - fr[3],
                "feed_round_matches_cache": fr[3] == g["start"],
            })

        # ---- gaps >= 10 min, big gaps (weekends / holidays), open-clock distribution
        gaps_out = []
        big = []
        open_stats = {"gaps_total": 0, "fully_open_gaps": Counter(), "fully_open_max_s": 0,
                      "age_reached_while_open": Counter(), "max_age_while_open_s": 0,
                      "over_60m_while_open": []}
        for gi, g in enumerate(gaps):
            a, b = max(g["start"], t0), g["end"]
            if b <= t0:
                continue
            open_stats["gaps_total"] += 1
            # clock pieces within the gap
            pieces = []
            j = max(bisect.bisect_right(starts, g["start"]) - 1, 0)
            while j < len(segs) and segs[j][0] < g["end"]:
                s0, s1, c = segs[j]
                lo, hi = max(s0, g["start"]), min(s1, g["end"])
                if hi > lo:
                    pieces.append([lo, hi, c])
                j += 1
            open_pieces = [p for p in pieces if p[2] == "O"]
            fully_open = len(pieces) == 1 and pieces[0][2] == "O" and not g["ongoing"]
            if fully_open:
                for th in (15, 30, 60):
                    if g["len"] > th * 60:
                        open_stats["fully_open_gaps"][">%dm" % th] += 1
                open_stats["fully_open_max_s"] = max(open_stats["fully_open_max_s"], g["len"])
            if open_pieces:
                last_open_end = max(p[1] for p in open_pieces)
                age_open = last_open_end - g["start"]
                for th in (15, 30, 60):
                    if age_open > th * 60:
                        open_stats["age_reached_while_open"][">%dm" % th] += 1
                open_stats["max_age_while_open_s"] = max(open_stats["max_age_while_open_s"], age_open)
                if age_open > 60 * 60:
                    first_open_after = None
                    for p in open_pieces:
                        if p[1] - g["start"] > 3600:
                            first_open_after = max(p[0], g["start"] + 3600)
                            break
                    open_stats["over_60m_while_open"].append({
                        "gap_start": iso(g["start"]), "gap_end": iso(g["end"]),
                        "gap_start_et": et_label(g["start"]), "gap_len_h": hours(g["len"]),
                        "age_reached_while_open_min": round(age_open / 60.0, 2),
                        "open_time_with_age_ge_60m_min": round(sum(
                            max(0, p[1] - max(p[0], g["start"] + 3600)) for p in open_pieces) / 60.0, 2),
                        "first_open_second_with_age_ge_60m": iso(first_open_after),
                        "fully_open_gap": fully_open, "ongoing": g["ongoing"]})
            if g["len"] >= SAMPLE_GAP:
                go = {"start": iso(g["start"]), "end": iso(g["end"]), "start_ts": g["start"],
                      "end_ts": g["end"], "len_min": round(g["len"] / 60.0, 2),
                      "ongoing": g["ongoing"], "start_et": et_label(g["start"]),
                      "clock_pieces": [[iso(p[0]), iso(p[1]), {"U": "UNKNOWN", "S": "shut", "O": "open"}[p[2]]]
                                       for p in pieces],
                      "samples": samples_by_gap.get(gi, [])}
                if not g["ongoing"] and g["ans_before"]:
                    go["price_step_pct"] = round((g["ans_after"] - g["ans_before"]) * 100.0 / g["ans_before"], 4)
                gaps_out.append(go)
            if g["len"] >= BIG_GAP:
                T1 = g["end"]
                info = {"gap_start": iso(g["start"]), "gap_end": iso(T1) if not g["ongoing"] else None,
                        "gap_start_et": et_label(g["start"]),
                        "gap_end_et": et_label(T1) if not g["ongoing"] else None,
                        "gap_len_h": hours(g["len"]), "ongoing": g["ongoing"],
                        "last_answer_before": g["ans_before"] / 1e8,
                        "first_answer_after": (g["ans_after"] / 1e8 if g["ans_after"] else None),
                        "price_step_pct": (round((g["ans_after"] - g["ans_before"]) * 100.0 / g["ans_before"], 4)
                                           if g["ans_after"] else None)}
                # clock close relative to the feed's last update
                close_t = None
                for p in pieces:
                    if p[2] == "S":
                        close_t = p[0]
                        break
                c_at_start = cls_at(g["start"])
                if c_at_start == "S":
                    # clock was already shut when the feed went quiet; find the run start
                    j = bisect.bisect_right(starts, g["start"]) - 1
                    close_t = segs[j][0]
                info["clock_at_last_update"] = {"U": "UNKNOWN", "S": "shut", "O": "open"}[c_at_start]
                info["clock_shut_at"] = iso(close_t)
                info["clock_shut_minus_last_update_min"] = (round((close_t - g["start"]) / 60.0, 2)
                                                            if close_t is not None else None)
                if not g["ongoing"]:
                    c_before = cls_at(T1 - 1)
                    info["clock_just_before_first_update"] = {"U": "UNKNOWN", "S": "shut", "O": "open"}[c_before]
                    open_t = None
                    if c_before == "O":
                        j = bisect.bisect_right(starts, T1 - 1) - 1
                        open_t = segs[j][0]
                        # identify the binary-searched transition at that moment
                        tr = [x for x in transitions.get(i, []) if x["ts"] == open_t and x["to"] == "O"]
                        info["clock_open_at"] = iso(open_t)
                        info["clock_open_block"] = tr[0]["block"] if tr else None
                        info["clock_open_from"] = tr[0]["from"] if tr else None
                        info["clock_open_regime"] = (REGIME_NAMES[tr[0]["regime"]] if tr else None)
                        info["reopen_lag_min"] = round((T1 - open_t) / 60.0, 2)
                        info["reopen_lag_s"] = T1 - open_t
                    elif c_before == "S":
                        nxt = [s for s in segs if s[0] >= T1 and s[2] == "O"]
                        open_t = nxt[0][0] if nxt else None
                        info["clock_open_at"] = iso(open_t)
                        info["reopen_lag_min"] = round((T1 - open_t) / 60.0, 2) if open_t else None
                        info["reopen_lag_s"] = (T1 - open_t) if open_t else None
                        info["note"] = "feed resumed while the clock still said shut (negative lag)"
                    else:
                        info["clock_open_at"] = None
                        info["reopen_lag_min"] = None
                        info["note"] = "clock UNKNOWN when the feed resumed"
                    # feed rounds immediately after the reopen
                    k = g["k"] + 1
                    info["first_rounds_after"] = [{"utc": iso(R[k + d][3]), "answer": R[k + d][1] / 1e8}
                                                  for d in range(3) if k + d < len(R) and R[k + d][3] <= t_end]
                big.append(info)

        # ---- guard intervals
        elem = guard_intervals(U, segs, bos, t0, t_end, regime_changes(grid, i))
        merged = merge_guard(elem)
        rule_total = Counter()
        for a, b, r in elem:
            for ch in r:
                rule_total[ch] += b - a
        guarded_s = sum(m["end"] - m["start"] for m in merged)
        g_starts = [m["start"] for m in merged]
        e_starts = [e[0] for e in elem]

        # ---- feed behaviour while the clock said shut
        upd_shut = [r for r in R if t0 <= r[3] <= t_end and cls_at(r[3]) == "S"]
        upd_unknown = [r for r in R if t0 <= r[3] <= t_end and cls_at(r[3]) == "U"]
        weekend_upd = []
        for r in R:
            if not (t0 <= r[3] <= t_end):
                continue
            d = datetime.fromtimestamp(r[3], timezone.utc) - timedelta(hours=5)
            # Sat all day, Fri after 20:00 ET, Sun before 20:00 ET
            if d.weekday() == 5 or (d.weekday() == 4 and d.hour >= 20) or (d.weekday() == 6 and d.hour < 20):
                weekend_upd.append(r)
        shut_live = []
        for a, b, c in shut_runs:
            n_upd = bisect.bisect_left(U, b) - bisect.bisect_left(U, a)
            # seconds of this shut run where feed age < 15 min (feed "live")
            live = 0
            k = max(bisect.bisect_right(U, a) - 1, 0)
            while k < len(U) and U[k] < b:
                lo = max(U[k], a)
                hi = min(U[k] + SHUT_MIN_AGE, b, U[k + 1] if k + 1 < len(U) else b)
                if hi > lo:
                    live += hi - lo
                k += 1
            tr = [x for x in transitions.get(i, []) if x["ts"] == a and x["to"] == "S"]
            st = tr[0] if tr else None
            mins = (a % 86400) // 60
            near_boundary = any(abs(mins - m) <= 4 for m in (8 * 60 + 55, 14 * 60 + 25, 20 * 60 + 55, 55))
            if b - a >= BIG_GAP:
                kind = "weekend/holiday"
            elif st and st["halted"]:
                kind = "halted"
            elif near_boundary and 180 <= b - a <= 480:
                kind = "session-boundary (03:55/09:25/15:55/19:55 ET)"
            elif b - a < 120:
                kind = "phantom<2min"
            else:
                kind = "other"
            shut_live.append({"start": iso(a), "end": iso(b), "len_min": round((b - a) / 60.0, 2),
                              "start_et": et_label(a), "kind": kind,
                              "attested": ({"regime": REGIME_NAMES[st["regime"]] if st["regime"] < 5 else st["regime"],
                                            "cap": str(st["cap"]), "halted": bool(st["halted"]),
                                            "block": st["block"]} if st else None),
                              "feed_updates_inside": n_upd,
                              "feed_live_min": round(live / 60.0, 2)})
        phantom = [s for s in shut_live if s["len_min"] < 60]
        kinds = defaultdict(lambda: {"count": 0, "minutes": 0.0, "feed_updates_inside": 0, "feed_live_min": 0.0})
        for s_ in shut_live:
            k_ = kinds[s_["kind"]]
            k_["count"] += 1
            k_["minutes"] = round(k_["minutes"] + s_["len_min"], 2)
            k_["feed_updates_inside"] += s_["feed_updates_inside"]
            k_["feed_live_min"] = round(k_["feed_live_min"] + s_["feed_live_min"], 2)

        # ---- transactions
        mtx = txs[sym]
        RU, RA = U, ANS
        txs_out = []
        totals = defaultdict(lambda: {"count": 0, "usd": 0.0})
        inguard = defaultdict(lambda: {"count": 0, "usd": 0.0})
        for t in mtx:
            ts = t["timestamp"]
            if ts < t0:
                continue
            typ = t["type"]
            d = t["data"] or {}
            px = price_at(RU, RA, ts)
            usd = None
            row = {"txHash": t["txHash"], "block": t["blockNumber"], "logIndex": t["logIndex"],
                   "ts": ts, "utc": iso(ts), "type": typ, "user": (t.get("user") or {}).get("address")}
            if typ in ("Supply", "Withdraw", "Borrow", "Repay"):
                row["assets_usdc"] = int(d["assets"]) / 1e6
                usd = row["assets_usdc"]
            elif typ in ("SupplyCollateral", "WithdrawCollateral"):
                row["assets_collateral"] = int(d["assets"]) / 1e18
                row["feed_price"] = px / 1e8 if px else None
                usd = row["assets_collateral"] * row["feed_price"] if px else None
            elif typ == "Liquidation":
                row["repaid_usdc"] = int(d["repaidAssets"]) / 1e6
                row["seized_collateral"] = int(d["seizedAssets"]) / 1e18
                row["bad_debt_usdc"] = int(d["badDebtAssets"]) / 1e6
                row["liquidator"] = d.get("liquidator")
                row["feed_price"] = px / 1e8 if px else None
                row["seized_usd"] = row["seized_collateral"] * row["feed_price"] if px else None
                usd = row["repaid_usdc"]
            row["usd"] = round(usd, 6) if usd is not None else None
            totals[typ]["count"] += 1
            totals[typ]["usd"] += usd or 0.0
            gi = in_intervals(g_starts, merged, ts)
            if gi is not None:
                k = bisect.bisect_right(U, ts) - 1
                row["feed_age_min"] = round((ts - U[k]) / 60.0, 2)
                row["clock"] = {"U": "UNKNOWN", "S": "shut", "O": "open"}[cls_at(ts)]
                ej = bisect.bisect_right(e_starts, ts) - 1
                row["rules"] = elem[ej][2] if ej >= 0 and elem[ej][0] <= ts < elem[ej][1] else None
                row["guard_interval"] = [iso(gi["start"]), iso(gi["end"])]
                inguard[typ]["count"] += 1
                inguard[typ]["usd"] += usd or 0.0
                txs_out.append(row)

        per_market_ctx[sym].update(elem=elem, merged=merged, txs_out=txs_out)
        mres = {
            "marketId": mid, "wrapper": wrapper, "oracle": oracle, "feed": feed,
            "aggregator": meta["onchain"][sym]["feed"]["aggregator"],
            "feed_description": meta["onchain"][sym]["feed"]["description"],
            "config_check_problems": meta["onchain"][sym]["problems"],
            "clock_asset": meta["onchain"][sym]["clockAsset"],
            "period": {"start": iso(t0), "end": iso(t_end), "hours": hours(t_end - t0)},
            "rounds": {"total_in_aggregator": len(R), "first": iso(R[0][3]), "last": iso(R[-1][3]),
                       "in_period": sum(1 for r in R if t0 <= r[3] <= t_end)},
            "clock": {
                "first_attestation_seen": iso(first_att),
                "attestations_seen_on_grid": len(att),
                "hours_by_class": {{"U": "UNKNOWN", "S": "shut", "O": "open"}[k]: hours(v)
                                   for k, v in cls_time.items()},
                "unknown_runs_after_first_attestation": [
                    {"start": iso(a), "end": iso(b), "len_min": round((b - a) / 60.0, 2)}
                    for a, b, c in unknown_runs if first_att and a >= first_att],
                "shut_run_kinds": dict(kinds),
                "shut_runs": shut_live,
                "blackouts": [{"start": iso(a), "end": iso(b)} for a, b in bos if b > t0],
                "nonces_seen": sorted({x["nonce"] for x in att}),
            },
            "gaps_ge_10min": gaps_out,
            "big_gaps_ge_6h": big,
            "open_clock_gap_distribution": {
                "gaps_in_period": open_stats["gaps_total"],
                "fully_open_gaps_count": dict(open_stats["fully_open_gaps"]),
                "fully_open_gap_max_min": round(open_stats["fully_open_max_s"] / 60.0, 2),
                "gaps_whose_age_while_open_exceeded": dict(open_stats["age_reached_while_open"]),
                "max_age_while_open_min": round(open_stats["max_age_while_open_s"] / 60.0, 2),
                "age_over_60m_while_open": open_stats["over_60m_while_open"],
            },
            "guard": {
                "total_hours": hours(guarded_s),
                "hours_by_rule": {k: hours(v) for k, v in sorted(rule_total.items())},
                "hours_in_intervals_ge_6h": hours(sum(m["end"] - m["start"] for m in merged
                                                      if m["end"] - m["start"] >= BIG_GAP)),
                "hours_in_intervals_lt_6h_by_rule": {k: hours(v) for k, v in sorted(sum(
                    (m["by_rule_s"] for m in merged if m["end"] - m["start"] < BIG_GAP), Counter()).items())},
                "intervals": [{"start": iso(m["start"]), "end": iso(m["end"]),
                               "start_et": et_label(m["start"]), "hours": hours(m["end"] - m["start"]),
                               "rules_s": dict(m["by_rule_s"])} for m in merged],
            },
            "feed_vs_clock": {
                "updates_while_clock_shut": len(upd_shut),
                "updates_while_clock_unknown": len(upd_unknown),
                "updates_in_weekend_window_fri20_sun20_et": len(weekend_upd),
                "weekend_window_updates": [{"utc": iso(r[3]), "et": et_label(r[3]), "answer": r[1] / 1e8}
                                           for r in weekend_upd][:200],
                "shut_runs_under_60min": phantom,
            },
            "clock_sample_check": {"samples": nsamp, "mismatch_vs_reconstruction": mismatch,
                                   "feed_updatedAt_mismatch_vs_rounds": feed_mismatch},
            "tx_totals_in_period": {k: {"count": v["count"], "usd": round(v["usd"], 2)}
                                    for k, v in sorted(totals.items())},
            "tx_in_guard_by_type": {k: {"count": v["count"], "usd": round(v["usd"], 2)}
                                    for k, v in sorted(inguard.items())},
        }
        result["markets"][sym] = mres

    # ---- receipts + positions for in-guard oracle-touching txs
    hashes = []
    for sym in per_market_ctx:
        for row in per_market_ctx[sym]["txs_out"]:
            if row["type"] in ORACLE_TYPES:
                hashes.append(row["txHash"])
    rc = stage_receipts(rpc, cache, hashes)
    wants = []
    for sym, wrapper, mid, oracle, feed in MARKETS:
        for row in per_market_ctx[sym]["txs_out"]:
            r = rc.get(row["txHash"])
            ev = None
            if r:
                cand = [x for x in r["morpho_logs"] if x["id"].lower() == mid.lower()
                        and x["kind"] == row["type"]]
                byidx = [x for x in cand if x["logIndex"] == row["logIndex"]]
                ev = (byidx or cand or [None])[0]
            if ev:
                row["caller"] = ev.get("caller")
                row["onBehalf"] = ev.get("onBehalf")
                row["receiver"] = ev.get("receiver")
                row["tx_from"] = r["from"]
                row["tx_to"] = r["to"]
            if row["type"] == "WithdrawCollateral":
                who = row.get("onBehalf") or row["user"]
                row["_who"] = who
                wants += [(mid, who, row["block"] - 1), (mid, who, row["block"])]
    pos = stage_positions(rpc, cache, wants)

    summary = {}
    for sym, wrapper, mid, oracle, feed in MARKETS:
        refused = defaultdict(lambda: {"count": 0, "usd": 0.0})
        passed = defaultdict(lambda: {"count": 0, "usd": 0.0})
        ambiguous = []
        for row in per_market_ctx[sym]["txs_out"]:
            typ = row["type"]
            usd = row["usd"] or 0.0
            if typ in ("Borrow", "Liquidation"):
                row["oracle_called"] = True
            elif typ == "WithdrawCollateral":
                who = row.pop("_who")
                pre = pos(mid, who, row["block"] - 1)
                post = pos(mid, who, row["block"])
                row["borrowShares_pre_block"] = pre[1] if pre else None
                row["borrowShares_post_block"] = post[1] if post else None
                r = rc.get(row["txHash"])
                repay_before = False
                if r:
                    repay_before = any(x["kind"] in ("Repay", "Liquidation") and x["id"].lower() == mid.lower()
                                       and (x.get("onBehalf") or "").lower() == who.lower()
                                       and x["logIndex"] < row["logIndex"] for x in r["morpho_logs"])
                if pre is None or post is None:
                    row["oracle_called"] = None  # position read failed
                    ambiguous.append(row["txHash"])
                elif post[1] > 0:
                    row["oracle_called"] = True
                elif pre[1] > 0 and not repay_before:
                    row["oracle_called"] = None  # debt repaid later in the same block by another tx
                    ambiguous.append(row["txHash"])
                else:
                    row["oracle_called"] = False
            else:
                row["oracle_called"] = False
            if row["oracle_called"]:
                row["would_be_refused"] = True
                refused[typ]["count"] += 1
                refused[typ]["usd"] += usd
                all_refused.append(dict(row, market=sym))
            else:
                row["would_be_refused"] = False if row["oracle_called"] is False else None
                key = typ if row["oracle_called"] is False else typ + "(ambiguous)"
                if typ == "WithdrawCollateral" and row["oracle_called"] is False:
                    key = "WithdrawCollateral(no debt, oracle not called)"
                passed[key]["count"] += 1
                passed[key]["usd"] += usd
        m = result["markets"][sym]
        m["refused_in_guard"] = {k: {"count": v["count"], "usd": round(v["usd"], 2)} for k, v in sorted(refused.items())}
        m["not_refused_in_guard"] = {k: {"count": v["count"], "usd": round(v["usd"], 2)} for k, v in sorted(passed.items())}
        m["withdraw_collateral_ambiguous"] = ambiguous
        m["in_guard_txs"] = per_market_ctx[sym]["txs_out"]
        summary[sym] = {
            "guarded_hours": m["guard"]["total_hours"],
            "guarded_hours_by_rule": m["guard"]["hours_by_rule"],
            "refused": m["refused_in_guard"],
            "not_refused_in_guard": m["not_refused_in_guard"],
            "reopens": [{"gap_end": b["gap_end"], "lag_min": b.get("reopen_lag_min"),
                         "step_pct": b["price_step_pct"]} for b in m["big_gaps_ge_6h"]],
        }
    result["summary"] = summary
    tot_ref = defaultdict(lambda: {"count": 0, "usd": 0.0})
    tot_pass = defaultdict(lambda: {"count": 0, "usd": 0.0})
    for sym in result["markets"]:
        for k, v in result["markets"][sym]["refused_in_guard"].items():
            tot_ref[k]["count"] += v["count"]
            tot_ref[k]["usd"] = round(tot_ref[k]["usd"] + v["usd"], 2)
        for k, v in result["markets"][sym]["not_refused_in_guard"].items():
            tot_pass[k]["count"] += v["count"]
            tot_pass[k]["usd"] = round(tot_pass[k]["usd"] + v["usd"], 2)
    result["totals"] = {"refused_in_guard": dict(tot_ref), "not_refused_in_guard": dict(tot_pass),
                        "guarded_hours": {s_: result["markets"][s_]["guard"]["total_hours"] for s_ in result["markets"]}}
    result["refused_all"] = sorted(all_refused, key=lambda r: r["ts"])
    result["transition_endpoint_disagreements"] = bad_end
    return result


# --------------------------------------------------------------------------- main


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--cache", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--rpc", default=RPC_URL)
    ap.add_argument("--grid", type=int, default=100, help="clock grid step in blocks (~1 s each)")
    ap.add_argument("--rps", type=float, default=4.0)
    ap.add_argument("--workers", type=int, default=4)
    ap.add_argument("--refresh-head", action="store_true")
    ap.add_argument("--to-block", type=int, default=0)
    ap.add_argument("--no-gap-samples", action="store_true", help="skip direct clock samples in gaps (testing)")
    ap.add_argument("--shut-min-age-s", type=int, default=SHUT_MIN_AGE, help="rule A: feed age while shut")
    ap.add_argument("--open-max-age-s", type=int, default=OPEN_MAX_AGE,
                    help="rule B: feed age while open in the regular session")
    ap.add_argument("--offhours-max-age-s", type=int, default=OFFHOURS_MAX_AGE,
                    help="rule B: feed age while open in the extended and overnight sessions")
    args = ap.parse_args()
    g = globals()
    g["SHUT_MIN_AGE"], g["OPEN_MAX_AGE"] = args.shut_min_age_s, args.open_max_age_s
    g["OFFHOURS_MAX_AGE"] = args.offhours_max_age_s

    cache = Cache(args.cache)
    rpc = RPC(args.rpc, rps=args.rps, workers=args.workers)
    t_start = time.time()
    meta = stage_meta(rpc, cache, args.refresh_head, args.to_block)
    rounds = stage_rounds(rpc, cache, meta)
    grid = stage_grid(rpc, cache, meta, args.grid)
    grid, complete_info = stage_complete(rpc, cache, grid)
    prober = Prober(rpc, cache)
    transitions, bad_end = stage_refine(prober, grid)
    txs_api = stage_txs(cache, meta)
    txs = stage_chain_txs(rpc, cache, meta)
    tx_source = compare_tx_sources(txs, txs_api)
    log("tx sources", json.dumps(tx_source))
    res = analyse(args, rpc, cache, meta, rounds, grid, transitions, bad_end, prober, txs)

    # grid diagnostics: spacing of distinct attestations (for the "missed attestation" caveat)
    diag = {}
    for i, (sym, *_r) in enumerate(MARKETS):
        att = attestations(grid, i)
        diffs = [b["observedAt"] - a["observedAt"] for a, b in zip(att, att[1:])]
        spacing_hist = Counter()
        for d_ in diffs:
            spacing_hist["<60s" if d_ < 60 else "60-119s" if d_ < 120 else "120-239s" if d_ < 240
                         else "240-359s" if d_ < 360 else "360-1800s" if d_ <= 1800 else ">1800s"] += 1
        diag[sym] = {"attestations": len(att), "min_spacing_s": min(diffs) if diffs else None,
                     "spacing_lt_grid_count": sum(1 for d in diffs if d < args.grid),
                     "spacing_hist": dict(spacing_hist),
                     "median_spacing_s": sorted(diffs)[len(diffs) // 2] if diffs else None}
    res["meta"] = {
        "generated_at": iso(time.time()),
        "rpc": args.rpc, "morpho_api": MORPHO_API,
        "to_block": meta["to_block"], "to_ts": meta["to_ts"], "to_utc": iso(meta["to_ts"]),
        "grid_step_blocks": args.grid, "grid_samples_incl_extra": len(grid),
        "completeness": complete_info,
        "grid_first_block": grid[0][0], "grid_first_utc": iso(grid[0][1]),
        "probes_cached": len(prober.data),
        "rule": {"A_shut_min_age_s": SHUT_MIN_AGE, "B_open_max_age_s": OPEN_MAX_AGE,
                 "B_offhours_max_age_s": OFFHOURS_MAX_AGE,
                 "failopen_age_s": FAILOPEN_AGE, "max_attestation_age_s": MAX_ATTESTATION_AGE,
                 "blackout_window_s": BLACKOUT_WINDOW},
        "attestation_spacing": diag,
        "transitions_binary_searched": sum(len(v) for v in transitions.values()),
        "tx_source": "Morpho event logs read from chain (eth_getLogs, every block from market "
                     "creation to to_block); the Morpho API list is only compared against it",
        "tx_source_vs_api": tx_source,
        "rpc_http_requests_this_run": rpc.n_http,
        "runtime_s": round(time.time() - t_start, 1),
        "notes": [
            "Clock timeline: MarketClock.stateOf + blackoutUntil sampled every grid-step blocks; every "
            "class change between two samples was binary-searched to the exact block with the "
            "contract's own regime()/primaryCapNow()/stateOf().halted views.",
            "Completeness: every grid interval in which observedAt changed was re-probed <= 5 s "
            "before the attestation it ends on (recursively), so only a state that lived < ~5 s "
            "could be missed.",
            "USD: USDC legs at $1.00; collateral legs at the Chainlink feed answer in force at the "
            "transaction's timestamp (the stale price during a gap).",
            "WithdrawCollateral only calls the oracle when the position has debt (Morpho "
            "_isHealthy returns early on borrowShares == 0); classified by Morpho.position() "
            "at the tx block and the block before, plus same-tx Repay events.",
            "Times are block timestamps (unix seconds); ET labels use UTC-5 (EST).",
        ],
    }
    os.makedirs(os.path.dirname(os.path.abspath(args.out)), exist_ok=True)
    with open(args.out, "w") as f:
        json.dump(res, f, indent=1, default=lambda o: dict(o) if isinstance(o, Counter) else str(o))
    log("wrote", args.out, "http requests:", rpc.n_http)


if __name__ == "__main__":
    main()
