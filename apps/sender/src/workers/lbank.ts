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
 *   <- {"data":{"op":"sub","code":200,"message":"success"},"sessionId":"...",
 *       "tid":"<id>","tps":{"ch":"spot","p":{"l":50,"pairs":["BTC_USDT"]},"t":"depth"},"ts":...}
 *   <- {"data":{"op":"sub","code":40002,"message":"symbol not found: NOPE_USDT"},
 *       "sessionId":"...","tid":"<id>","tps":{"ch":"spot","p":{"pairs":["NOPE_USDT"]},"t":"depth"},"ts":...}
 *
 * Every ack covers exactly one pair (echoed in `tps.p.pairs`), so a frame of
 * 10 pairs gets 10 acks. Codes: 200 success, 40001 bad parameter (`invalid
 * depth limit, allowed: 25|50|100|200`), 40002 unknown symbol (`symbol not
 * found` / `symbol not listed`). A rejected ack drops `p.l`.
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
 * 30 s and expects `{"op":"pong","ts":<echoed ts>}`; the client also sends
 * `{"op":"ping","ts":<now>}` (docs: every 20 s) and gets
 * `{"op":"pong","ts":<echo>,"sts":<server ts>}`. No ping/pong opcode. A frame
 * that is not JSON is answered in plain text: `Unsupported message: <frame>`.
 *
 * Unsubscribing repeats the topic and the depth level:
 *   -> {"op":"unsub","ts":...,"tid":"<id>","tps":[
 *        {"t":"depth","ch":"spot","p":{"pairs":["ETH_USDT"],"l":50}}]}
 * and is acked with `data.op: "unsub"` (that ack carries no `tid`).
 *
 * Limits observed live (2026-12-10): 10 pairs per frame; no per-connection cap
 * hit at 300 concurrent subscriptions, and 100 subscriptions on one socket all
 * streamed (BTC ~4 depth/s) with no throttling. The front end's legacy V2-style
 * socket on `lbkex.net` did throttle and silently drop, which is another reason
 * to stay on V3.
 */

import type { WebSocketAPIMessage } from "@lbankcom/lbank-connector";
import { type Static, Type } from "typebox";
import { Value } from "typebox/value";

export const LBANK_WS_URL = "wss://openapi.lbank.com/wss/openapi/public";
export const LBANK_QUOTE = "USDT";

/** Levels per side. Spot allows 25, 50, 100 or 200; 50 matches the receiver. */
export const DEPTH_LEVELS = 50 satisfies LbankDepthLimit;

/** Above this many pairs in one subscribe frame the server answers `{}` and ignores it. */
export const MAX_PAIRS_PER_FRAME = 10;

// ---------------------------------------------------------------------------
// Wire types (V3 public socket). Shapes are from live captures (2026-12-13).
// ---------------------------------------------------------------------------

/** The depth levels spot accepts; anything else is acked 40001. */
export type LbankDepthLimit = 25 | 50 | 100 | 200;

export type LbankOp = "sub" | "unsub";

/** `["price", "base_quantity"]` as LBank sends it, e.g. `["48263.4", "1.93198"]`. */
export type LbankRawLevel = [price: string, quantity: string];

/** A topic: what to (un)subscribe, and what every ack and push echoes back. */
export type LbankDepthTopic<P = LbankDepthParams> = {
    t: "depth";
    ch: "spot";
    p: P;
};

export type LbankDepthParams = { pairs: string[]; l: LbankDepthLimit };

/** Client -> server: subscribe or unsubscribe (at most 10 pairs in total). */
export type LbankTopicRequest = {
    op: LbankOp;
    /** Client time in ms. */
    ts: number;
    /** Echoed on `sub` acks (not on `unsub` acks). */
    tid: string;
    tps: LbankDepthTopic[];
};

/** Both directions: the server pings every 30 s, the client every 20 s. */
export const LbankPingSchema = Type.Object({
    op: Type.Literal("ping"),
    ts: Type.Number(),
});

export type LbankPing = Static<typeof LbankPingSchema>;

/** Both directions; the server's reply to our ping adds `sts` (server time). */
export const LbankPongSchema = Type.Object({
    op: Type.Literal("pong"),
    ts: Type.Number(),
    sts: Type.Optional(Type.Number()),
});

export type LbankPong = Static<typeof LbankPongSchema>;

/** Every frame the worker sends. */
export type LbankClientMessage = LbankTopicRequest | LbankPing | LbankPong;

/** Known ack codes; LBank may send others. */
export const LbankAckCode = {
    Success: 200,
    /** e.g. `invalid depth limit, allowed: 25|50|100|200`. */
    InvalidParameter: 40001,
    /** `symbol not found: X_USDT` / `symbol not listed: X_USDT`. */
    UnknownSymbol: 40002,
} as const;

const DepthLimitSchema = Type.Union([
    Type.Literal(25),
    Type.Literal(50),
    Type.Literal(100),
    Type.Literal(200),
]);

/** The topic an ack or a push echoes: exactly one pair. */
const EchoedTopicSchema = Type.Object({
    t: Type.Literal("depth"),
    ch: Type.Literal("spot"),
    p: Type.Object({
        pairs: Type.Tuple([Type.String()]),
        /** Dropped when the pair is rejected. */
        l: Type.Optional(DepthLimitSchema),
    }),
});

/**
 * Server -> client: one ack per pair of a request. Only `data` and `tps` are
 * relied on; the metadata is optional so a missing field cannot hide an ack.
 */
export const LbankAckSchema = Type.Object({
    data: Type.Object({
        op: Type.Union([Type.Literal("sub"), Type.Literal("unsub")]),
        code: Type.Number(),
        message: Type.String(),
    }),
    /** Server-side connection id, e.g. `/172.30.15.240:55988<uuid>`. */
    sessionId: Type.Optional(Type.String()),
    /** Absent on `unsub` acks. */
    tid: Type.Optional(Type.String()),
    tps: EchoedTopicSchema,
    ts: Type.Optional(Type.Number()),
});

/** `["price", "base_quantity"]` as sent. */
const RawLevelSchema = Type.Tuple([
    Type.Union([Type.String(), Type.Number()]),
    Type.Union([Type.String(), Type.Number()]),
]);

/** Server -> client: a complete book of up to `l` levels per side. */
export const LbankDepthPushSchema = Type.Object({
    ts: Type.Optional(Type.Number()),
    tps: Type.Optional(EchoedTopicSchema),
    data: Type.Object({
        /** The pair as subscribed (`BTC_USDT`). */
        s: Type.String(),
        l: Type.Optional(DepthLimitSchema),
        /** Bids, best (highest) first. */
        b: Type.Array(RawLevelSchema),
        /** Asks, best (lowest) first. */
        a: Type.Array(RawLevelSchema),
        /** Server time in ms. */
        t: Type.Optional(Type.Number()),
        /** Per-pair sequence; may repeat or skip, so not an integrity check. */
        q: Type.Optional(Type.Number()),
    }),
});

/** A bare `{}`: the request was dropped (over 10 pairs, or an unknown op). */
export const LbankDroppedSchema = Type.Object(
    {},
    { additionalProperties: false },
);

export type LbankAck = Static<typeof LbankAckSchema>;

export type LbankDepthPush = Static<typeof LbankDepthPushSchema>;

export type LbankDropped = Static<typeof LbankDroppedSchema>;

/** Every JSON frame the server sends. */
export type LbankServerMessage =
    | LbankAck
    | LbankDepthPush
    | LbankPing
    | LbankPong
    | LbankDropped;

// ---------------------------------------------------------------------------
// Parsed frames (what the worker acts on)
// ---------------------------------------------------------------------------

/** `[price, base_volume]`, e.g. `[48263.4, 1.93198]` for BTC_USDT. */
export type LbankLevel = [price: number, baseVolume: number];

export type LbankFrame =
    | { type: "depth"; pair: string; asks: LbankLevel[]; bids: LbankLevel[] }
    | {
          type: "ack";
          action: LbankOp;
          pair: string;
          code: number;
          message: string;
      }
    | { type: "ping"; ts: number }
    | { type: "pong"; ts: number }
    /** A bare `{}`: the frame was dropped, typically too many pairs or a bad shape. */
    | { type: "invalid" }
    /** The plain-text answer to a frame that was not JSON. */
    | { type: "unsupported"; message: string }
    | { type: "other" };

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

function topicRequest(
    op: LbankOp,
    pairs: string[],
    tid: string,
): LbankTopicRequest {
    return {
        op,
        ts: Date.now(),
        tid,
        tps: [{ t: "depth", ch: "spot", p: { pairs, l: DEPTH_LEVELS } }],
    };
}

export function subscribeFrame(
    pairs: string[],
    tid: string,
): LbankTopicRequest {
    return topicRequest("sub", pairs, tid);
}

/** Depth needs `p.l` on unsubscribe too, or the server rejects the request. */
export function unsubscribeFrame(
    pairs: string[],
    tid: string,
): LbankTopicRequest {
    return topicRequest("unsub", pairs, tid);
}

/** Answer a server `{"op":"ping"}` by echoing its `ts`. */
export function pongFrame(ts: number): LbankPong {
    return { op: "pong", ts };
}

export function pingFrame(ts: number): LbankPing {
    return { op: "ping", ts };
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

// ---------------------------------------------------------------------------
// Parsing. The input is untrusted: each guard checks every field it vouches for.
// ---------------------------------------------------------------------------

export const isLbankPing = (message: unknown): message is LbankPing =>
    Value.Check(LbankPingSchema, message);

export const isLbankPong = (message: unknown): message is LbankPong =>
    Value.Check(LbankPongSchema, message);

export const isLbankAck = (message: unknown): message is LbankAck =>
    Value.Check(LbankAckSchema, message);

export const isLbankDepthPush = (message: unknown): message is LbankDepthPush =>
    Value.Check(LbankDepthPushSchema, message);

export const isLbankDropped = (message: unknown): message is LbankDropped =>
    Value.Check(LbankDroppedSchema, message);

/** Any JSON object (an array or a scalar is not a frame). */
const FrameObjectSchema = Type.Object({});

/** Numeric levels; a row with a non-numeric price or size is skipped. */
function toLevels(rows: LbankDepthPush["data"]["b"]): LbankLevel[] {
    const levels: LbankLevel[] = [];

    for (const row of rows) {
        const price = Number(row[0]);
        const baseVolume = Number(row[1]);

        if (!Number.isFinite(price) || !Number.isFinite(baseVolume)) continue;
        levels.push([price, baseVolume]);
    }

    return levels;
}

const UNSUPPORTED_PREFIX = "Unsupported message:";

/** The connector hands over non-JSON frames as the raw string. */
const isRawText = (input: WebSocketAPIMessage): input is string =>
    typeof input === "string";

/**
 * Parse one frame: the text, or the object the LBank connector already parsed
 * (it hands over a parsed object for `{...}` frames and the raw string
 * otherwise). Returns `undefined` for anything unrecognisable so a malformed
 * frame cannot crash the worker.
 */
export function parseFrame(input: WebSocketAPIMessage): LbankFrame | undefined {
    let message;

    if (isRawText(input)) {
        if (input.startsWith(UNSUPPORTED_PREFIX)) {
            return {
                type: "unsupported",
                message: input.slice(UNSUPPORTED_PREFIX.length).trim(),
            };
        }

        try {
            message = JSON.parse(input);
        } catch {
            return undefined;
        }
    } else {
        message = input;
    }

    if (Array.isArray(message) || !Value.Check(FrameObjectSchema, message)) {
        return undefined;
    }

    if (isLbankPing(message)) return { type: "ping", ts: message.ts };

    if (isLbankPong(message)) return { type: "pong", ts: message.ts };

    if (isLbankAck(message)) {
        return {
            type: "ack",
            action: message.data.op,
            pair: message.tps.p.pairs[0],
            code: message.data.code,
            message: message.data.message,
        };
    }

    if (isLbankDepthPush(message)) {
        const asks = toLevels(message.data.a);
        const bids = toLevels(message.data.b);

        if (asks.length === 0 && bids.length === 0) return { type: "other" };

        return { type: "depth", pair: message.data.s, asks, bids };
    }

    if (isLbankDropped(message)) return { type: "invalid" };

    return { type: "other" };
}
