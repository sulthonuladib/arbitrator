import type { BookStreamAdapter } from "../book-stream";
import type { RawLevel } from "../local-orderbook";

/**
 * Bybit v5 public spot `orderbook.50.<SYMBOL>` (pushed every 20 ms): a
 * 50-level snapshot on subscribe, then deltas. Any snapshot (including a
 * `u=1` snapshot after a Bybit service restart) overwrites the local book, a
 * size of "0" deletes the level, and levels beyond depth 50 are dropped.
 *
 * On this channel `u` grows by exactly 1 per delta (observed live; the docs
 * give no gap rule), so a delta that skips ahead resyncs the book and one that
 * is not newer is a duplicate. There is no checksum.
 *
 * One invalid topic fails the **whole** subscribe batch (observed live:
 * `Invalid symbol :[orderbook.50.NOPEUSDT]`), so each subscribe carries a
 * `req_id` mapped to its topics: the named topics are rejected and the rest of
 * the batch is re-requested right away.
 */

type BybitLevel = [price: string, size: string];

export type BybitFrame = {
    op?: string;
    success?: boolean;
    ret_msg?: string;
    req_id?: string;
    conn_id?: string;
    topic?: string;
    type?: "snapshot" | "delta";
    ts?: number;
    data?: {
        s?: string;
        b?: BybitLevel[];
        a?: BybitLevel[];
        u?: number;
        seq?: number;
    };
};

export const BYBIT_DEPTH = 50;
const TOPIC_PREFIX = `orderbook.${BYBIT_DEPTH}.`;
const TOPIC_RE = /orderbook\.\d+\.[A-Z0-9]+/g;

/** Unacked requests are forgotten past this many (lost on a disconnect). */
const MAX_PENDING_REQUESTS = 500;

/** Subscribe `req_id` -> the topics in that request. */
const PendingRequests = new Map<string, string[]>();
let requestSequence = 0;

function trackRequest(keys: string[]): string {
    requestSequence += 1;
    const id = `sub-${requestSequence}`;
    PendingRequests.set(id, keys);

    if (PendingRequests.size > MAX_PENDING_REQUESTS) {
        const oldest = PendingRequests.keys().next().value;

        if (oldest !== undefined) PendingRequests.delete(oldest);
    }

    return id;
}

const asLevels = (rows: BybitLevel[] | undefined): RawLevel[] =>
    Array.isArray(rows) ? rows : [];

export const bybitAdapter: BookStreamAdapter = {
    url: "wss://stream.bybit.com/v5/public/spot",
    keyForSymbol: (symbol) => `${TOPIC_PREFIX}${symbol.toUpperCase()}USDT`,
    subscribeFrame: (keys) => ({
        op: "subscribe",
        req_id: trackRequest(keys),
        args: keys,
    }),
    unsubscribeFrame: (keys) => ({ op: "unsubscribe", args: keys }),
    // Spot accepts at most 10 args per subscribe request.
    batchSize: 10,
    maxDepth: BYBIT_DEPTH,
    sendIntervalMs: 50,
    // Bybit recommends a ping every 20 s.
    ping: { intervalMs: 20_000, frame: { op: "ping" } },
    idleTimeoutMs: 45_000,

    handleFrame(text, ctx) {
        // SAFETY: every field of the frame type is optional and checked before
        // use; a frame malformed below that level throws, and book-stream
        // catches and logs it instead of crashing the worker.
        const frame = JSON.parse(text) as BybitFrame;

        if (frame.op !== undefined) {
            if (frame.op !== "subscribe") return;

            const batch = frame.req_id
                ? PendingRequests.get(frame.req_id)
                : undefined;

            if (frame.req_id) PendingRequests.delete(frame.req_id);

            if (frame.success !== false) return;

            const message = frame.ret_msg ?? "subscribe failed";
            const invalid = new Set(message.match(TOPIC_RE) ?? []);

            if (invalid.size === 0) ctx.error(message);

            for (const topic of invalid) {
                if (ctx.get(topic)) ctx.reject(topic, message);
            }

            for (const topic of batch ?? []) {
                if (!invalid.has(topic)) ctx.retry(topic);
            }

            return;
        }

        if (!frame.topic?.startsWith(TOPIC_PREFIX) || !frame.data) return;
        const state = ctx.get(frame.topic);

        if (!state) return;

        const { b, a, u } = frame.data;

        if (frame.type === "snapshot") {
            ctx.snapshot(state, asLevels(b), asLevels(a), { sequence: u });

            return;
        }

        if (frame.type !== "delta" || !state.synced) return;

        if (u !== undefined && state.sequence !== undefined) {
            if (u <= state.sequence) return;

            if (u !== state.sequence + 1) {
                ctx.resync(state, `update gap u=${u} last=${state.sequence}`);

                return;
            }
        }

        ctx.delta(state, asLevels(b), asLevels(a), { sequence: u });
    },
};
