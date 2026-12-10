/**
 * LBank (lister slug `lbank`, USDT-quoted) websocket wire format. Pure helpers
 * only, so they can be tested without spawning the worker
 * (`orderbooks/lbank.ts`).
 *
 * The global venue moved to the **V3** API: the legacy V2 socket
 * (`wss://www.lbkex.net/ws/V2/`, `{"action":"subscribe","subscribe":"depth",
 * "depth":"50","pair":"btc_usdt"}`) is retired on 2027-01-01, so this worker
 * speaks V3 from the start.
 *
 * - Public market data: `wss://openapi.lbank.com/wss/openapi/public`
 *   (private is `.../wss/openapi/user/private`, REST is
 *   `https://openapi.lbank.com`; the host is documented in the V3 integration
 *   guide, not on the websocket pages).
 * - Spot pairs are `<BASE>_<QUOTE>` in upper case (`BTC_USDT`); a bulk
 *   `wss://www.lbank.com/old-wss/ccws/ws/V3/` socket the web front end uses
 *   takes lower-case `btc_usdt` but is a legacy bridge, not the API contract.
 * - Subscribe/unsubscribe batch a topic + up to 10 pairs per frame (the docs
 *   say 30; above 10 the server answers a bare `{}` and ignores the whole
 *   frame). Multiple `tps` elements in one frame count towards the same 10.
 *
 *   -> {"op":"sub","ts":...,"tid":"<id>","tps":[
 *        {"t":"depth","ch":"spot","p":{"pairs":["BTC_USDT","ETH_USDT"],"l":50}}]}
 *   <- {"data":{"op":"sub","code":200,"message":"success"},"tid":"<id>",
 *       "tps":{"ch":"spot","p":{"l":50,"pairs":["BTC_USDT"]},"t":"depth"},"ts":...}
 *   <- {"data":{"op":"sub","code":40002,"message":"symbol not found: NOPE_USDT"},
 *       "tid":"<id>","tps":{"ch":"spot","p":{"pairs":["NOPE_USDT"]},"t":"depth"}}
 *
 * Every ack covers exactly one pair (echoed in `tps.p.pairs`), so a frame of
 * 10 pairs gets 10 acks. Codes: 200 success, 40001 bad parameter (e.g. a depth
 * level other than 25/50/100/200), 40002 unknown symbol.
 *
 *   <- {"ts":...,"tps":{"ch":"spot","t":"depth","p":{"l":50,"pairs":["BTC_USDT"]}},
 *       "data":{"s":"BTC_USDT","l":50,
 *               "b":[["48263.4","1.93198"],...],"a":[["48263.52","0.1"],...],
 *               "t":...,"q":8887245436}}
 *
 * Each push is a **complete snapshot** of up to `l` levels (the docs: overwrite
 * the local level set), not an incremental update, so no local book is needed.
 * `q` is per-pair but may repeat or skip, so it is not an integrity check.
 * Levels are `[price, base_quantity]`, the shape the receiver expects for a
 * USDT-quoted venue.
 *
 * Heartbeat is JSON both ways: the server sends `{"op":"ping","ts":<ms>}` every
 * 30 s and expects `{"op":"pong","ts":"<echoed ts>"}`; the client also sends
 * `{"op":"ping","ts":<now>}` (docs: every 20 s) and gets
 * `{"op":"pong","ts":"<echo>","sts":<server ts>}`. No ping/pong opcode.
 *
 * Unsubscribing repeats the topic and the depth level:
 *   -> {"op":"unsub","ts":...,"tid":"<id>","tps":[
 *        {"t":"depth","ch":"spot","p":{"pairs":["ETH_USDT"],"l":50}}]}
 * and is acked with `data.op: "unsub"`.
 *
 * Limits observed live (2026-12-10): 10 pairs per frame; no per-connection cap
 * hit at 300 concurrent subscriptions, and 100 subscriptions on one socket all
 * streamed (BTC ~4 depth/s) with no throttling. The front end's legacy V2-style
 * socket on `lbkex.net` did throttle and silently drop, which is another reason
 * to stay on V3.
 */

export const LBANK_WS_URL = "wss://openapi.lbank.com/wss/openapi/public";
export const LBANK_QUOTE = "USDT";
/** Levels per side. Spot allows 25, 50, 100 or 200; 50 matches the receiver. */
export const DEPTH_LEVELS = 50;
/** Above this many pairs in one subscribe frame the server answers `{}` and ignores it. */
export const MAX_PAIRS_PER_FRAME = 10;

/** `[price, base_volume]`, e.g. `[48263.4, 1.93198]` for BTC_USDT. */
export type LbankLevel = [price: number, baseVolume: number];

export type LbankAckAction = "sub" | "unsub";

export type LbankFrame =
    | { type: "depth"; pair: string; asks: LbankLevel[]; bids: LbankLevel[] }
    | {
          type: "ack";
          action: LbankAckAction;
          pair: string;
          code: number;
          message: string;
      }
    | { type: "ping"; ts: number }
    | { type: "pong"; ts: number }
    /** A bare `{}`: the frame was dropped, typically too many pairs or a bad shape. */
    | { type: "invalid" }
    | { type: "other" };

type LbankTopic = {
    t?: string;
    ch?: string;
    p?: { pairs?: string[]; l?: number };
};

type LbankFrameRaw = {
    op?: string;
    ts?: number;
    sts?: number;
    tid?: string;
    tps?: LbankTopic | LbankTopic[];
    data?: {
        op?: string;
        code?: number;
        message?: string;
        s?: string;
        l?: number;
        b?: Array<[string | number, string | number]>;
        a?: Array<[string | number, string | number]>;
        t?: number;
        q?: number;
    };
};

/**
 * LBank lists spot pairs as `<BASE>_<QUOTE>` in upper case (`BTC_USDT`).
 * `market.exchangeSymbol` for this venue is CMC's `baseSymbol` (`BTC`) — the
 * same convention the other USDT workers use — so the pair is derived here.
 */
export function pairForSymbol(symbol: string): string {
    const base = symbol.trim().toUpperCase();
    if (base.endsWith(`_${LBANK_QUOTE}`)) return base;
    return `${base}_${LBANK_QUOTE}`;
}

function topicFrame(op: "sub" | "unsub", pairs: string[], tid: string): string {
    return JSON.stringify({
        op,
        ts: Date.now(),
        tid,
        tps: [{ t: "depth", ch: "spot", p: { pairs, l: DEPTH_LEVELS } }],
    });
}

export function subscribeFrame(pairs: string[], tid: string): string {
    return topicFrame("sub", pairs, tid);
}

/** Depth needs `p.l` on unsubscribe too, or the server rejects the request. */
export function unsubscribeFrame(pairs: string[], tid: string): string {
    return topicFrame("unsub", pairs, tid);
}

/** Answer a server `{"op":"ping"}` by echoing its `ts`. */
export function pongFrame(ts: number): string {
    return JSON.stringify({ op: "pong", ts });
}

export function pingFrame(ts: number): string {
    return JSON.stringify({ op: "ping", ts });
}

/** Split pairs into frames the server accepts (it ignores a frame with more than 10). */
export function chunkPairs(
    pairs: string[],
    size = MAX_PAIRS_PER_FRAME,
): string[][] {
    const chunks: string[][] = [];
    for (let i = 0; i < pairs.length; i += size) {
        chunks.push(pairs.slice(i, i + size));
    }
    return chunks;
}

function toLevels(
    rows: Array<[string | number, string | number]> | undefined,
): LbankLevel[] {
    if (!Array.isArray(rows)) return [];
    const levels: LbankLevel[] = [];
    for (const row of rows) {
        if (!Array.isArray(row)) continue;
        const price = Number(row[0]);
        const baseVolume = Number(row[1]);
        if (!Number.isFinite(price) || !Number.isFinite(baseVolume)) continue;
        levels.push([price, baseVolume]);
    }
    return levels;
}

/** `tps` is an array on requests, a single object on acks and pushes. */
function topicOf(
    tps: LbankTopic | LbankTopic[] | undefined,
): LbankTopic | undefined {
    if (Array.isArray(tps)) return tps[0];
    return tps;
}

/**
 * Parse one text frame. Returns `undefined` for anything that is not JSON so a
 * malformed frame cannot crash the worker; a dropped request comes back as a
 * bare `{}` and is reported as `invalid`.
 */
export function parseFrame(text: string): LbankFrame | undefined {
    let raw: LbankFrameRaw;
    try {
        raw = JSON.parse(text) as LbankFrameRaw;
    } catch {
        return undefined;
    }
    if (typeof raw !== "object" || raw === null) return undefined;

    if (raw.op === "ping") {
        return { type: "ping", ts: Number(raw.ts ?? 0) };
    }

    if (raw.op === "pong") {
        return { type: "pong", ts: Number(raw.ts ?? 0) };
    }

    const data = raw.data;

    // Ack of a sub/unsub frame; `tps.p.pairs` holds the one pair it covers.
    if (data && typeof data.op === "string") {
        if (data.op !== "sub" && data.op !== "unsub") return { type: "other" };
        const pair = topicOf(raw.tps)?.p?.pairs?.[0];
        if (!pair) return { type: "other" };
        return {
            type: "ack",
            action: data.op,
            pair,
            code: Number(data.code ?? 0),
            message: data.message ?? "",
        };
    }

    // Market data push; `data.s` is the pair as subscribed.
    if (data && typeof data.s === "string") {
        const asks = toLevels(data.a);
        const bids = toLevels(data.b);
        if (asks.length === 0 && bids.length === 0) return { type: "other" };
        return { type: "depth", pair: data.s, asks, bids };
    }

    if (Object.keys(raw).length === 0) return { type: "invalid" };
    return { type: "other" };
}
