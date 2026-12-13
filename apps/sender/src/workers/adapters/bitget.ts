import type { BookStreamAdapter } from "../book-stream";
import type { RawLevel } from "../local-orderbook";

/**
 * Bitget v2 public spot `books` channel: a 500-level snapshot on subscribe
 * (`pseq: 0`), then incremental updates. Every update's `pseq` equals the
 * previous frame's `seq`; a break resyncs the book. No checksum is sent on
 * this channel. Unlike Bybit, a bad pair fails only its own arg, and the error
 * frame carries that `arg` (and `op`).
 */

type BitgetLevel = [price: string, size: string];

type BitgetBookData = {
    asks?: BitgetLevel[];
    bids?: BitgetLevel[];
    seq?: number;
    pseq?: number;
    ts?: string;
};

export type BitgetFrame = {
    event?: string;
    op?: string;
    code?: number | string;
    msg?: string;
    arg?: { instType?: string; channel?: string; instId?: string };
    action?: "snapshot" | "update";
    data?: BitgetBookData[];
};

export const BITGET_CHANNEL = "books";
export const BITGET_SNAPSHOT_DEPTH = 500;

const asLevels = (rows: BitgetLevel[] | undefined): RawLevel[] =>
    Array.isArray(rows) ? rows : [];

const argsFor = (keys: string[]) =>
    keys.map((instId) => ({
        instType: "SPOT",
        channel: BITGET_CHANNEL,
        instId,
    }));

export const bitgetAdapter: BookStreamAdapter = {
    url: "wss://ws.bitget.com/v2/ws/public",
    keyForSymbol: (symbol) => `${symbol.toUpperCase()}USDT`,
    subscribeFrame: (keys) => ({ op: "subscribe", args: argsFor(keys) }),
    unsubscribeFrame: (keys) => ({ op: "unsubscribe", args: argsFor(keys) }),
    batchSize: 25,
    maxDepth: BITGET_SNAPSHOT_DEPTH,
    // Bitget allows 10 messages per second per connection.
    sendIntervalMs: 150,
    // "ping" -> "pong"; Bitget drops a connection that stops pinging.
    ping: { intervalMs: 30_000, frame: "ping" },
    idleTimeoutMs: 60_000,

    handleFrame(text, ctx) {
        if (text === "pong") return;
        // SAFETY: every field of the frame type is optional and checked before
        // use; a frame malformed below that level throws, and book-stream
        // catches and logs it instead of crashing the worker.
        const frame = JSON.parse(text) as BitgetFrame;

        if (frame.event) {
            if (frame.event !== "error") return;
            const message = `${frame.code ?? ""} ${frame.msg ?? ""}`.trim();
            const key = frame.arg?.instId;

            if (frame.op !== "unsubscribe" && key && ctx.get(key)) {
                ctx.reject(key, message);
            } else {
                ctx.error(message);
            }

            return;
        }

        if (frame.arg?.channel !== BITGET_CHANNEL || !frame.arg.instId) return;
        const state = ctx.get(frame.arg.instId);
        const data = frame.data?.[0];

        if (!state || !data) return;

        const meta = { sequence: data.seq };

        if (frame.action === "snapshot") {
            ctx.snapshot(state, asLevels(data.bids), asLevels(data.asks), meta);

            return;
        }

        if (frame.action !== "update" || !state.synced) return;

        if (data.pseq !== state.sequence) {
            ctx.resync(
                state,
                `sequence gap pseq=${data.pseq} last=${state.sequence}`,
            );

            return;
        }

        ctx.delta(state, asLevels(data.bids), asLevels(data.asks), meta);
    },
};
