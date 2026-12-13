import type { BookStreamAdapter } from "../book-stream";
import type { RawLevel } from "../local-orderbook";

/**
 * OKX v5 public `books` channel: a 400-level snapshot on subscribe, then
 * incremental updates every 100 ms (`books50-l2-tbt`/`books-l2-tbt` need a VIP
 * login, `books5` is too shallow).
 *
 * Integrity is the sequence chain (the `checksum` field is deprecated and
 * fixed to 0): every update's `prevSeqId` equals the previous frame's `seqId`.
 * A snapshot has `prevSeqId: -1`. After ~60 s without changes OKX sends an
 * update with empty sides and `prevSeqId === seqId`. A maintenance reset sends
 * an update whose `seqId` is *smaller* than `prevSeqId`, but its `prevSeqId`
 * still links, so the one check covers every case.
 */

type OkxLevel = [
    price: string,
    size: string,
    deprecated: string,
    orders: string,
];

type OkxBookData = {
    asks?: OkxLevel[];
    bids?: OkxLevel[];
    ts?: string;
    seqId?: number;
    prevSeqId?: number;
};

export type OkxFrame = {
    event?: string;
    code?: string;
    msg?: string;
    arg?: { channel?: string; instId?: string };
    action?: "snapshot" | "update";
    data?: OkxBookData[];
};

export const OKX_CHANNEL = "books";

/** Error frames carry no `arg`; the message names the pair as `instId:BTC-USDT`. */
const INST_ID_RE = /instId:([A-Z0-9-]+)/;

const asLevels = (rows: OkxLevel[] | undefined): RawLevel[] =>
    Array.isArray(rows) ? rows : [];

const argsFor = (keys: string[]) =>
    keys.map((instId) => ({ channel: OKX_CHANNEL, instId }));

export const okxAdapter: BookStreamAdapter = {
    // Port 8443 is being retired (notice 64010); 443 is the default.
    url: "wss://ws.okx.com/ws/v5/public",
    keyForSymbol: (symbol) => `${symbol.toUpperCase()}-USDT`,
    subscribeFrame: (keys) => ({ op: "subscribe", args: argsFor(keys) }),
    unsubscribeFrame: (keys) => ({ op: "unsubscribe", args: argsFor(keys) }),
    // OKX rejects only the bad arg of a batch, caps a request at 64 KB and a
    // connection at 480 subscribe/unsubscribe requests per hour: batch big.
    batchSize: 50,
    maxDepth: 400,
    sendIntervalMs: 100,
    // OKX drops a connection that is silent for 30 s; "ping" -> "pong".
    ping: { intervalMs: 20_000, frame: "ping" },
    idleTimeoutMs: 45_000,

    handleFrame(text, ctx) {
        if (text === "pong") return;
        // SAFETY: every field of the frame type is optional and checked before
        // use; a frame malformed below that level throws, and book-stream
        // catches and logs it instead of crashing the worker.
        const frame = JSON.parse(text) as OkxFrame;

        if (frame.event) {
            const message = `${frame.code ?? ""} ${frame.msg ?? ""}`.trim();

            if (frame.event === "error") {
                const key =
                    frame.arg?.instId ?? frame.msg?.match(INST_ID_RE)?.[1];

                if (key && ctx.get(key)) ctx.reject(key, message);
                else ctx.error(message);
            } else if (frame.event === "notice") {
                // e.g. 64008: the connection closes soon for an upgrade; the
                // runtime reconnects when it does.
                ctx.error(`notice ${message}`);
            }

            return;
        }

        if (frame.arg?.channel !== OKX_CHANNEL || !frame.arg.instId) return;
        const state = ctx.get(frame.arg.instId);
        const data = frame.data?.[0];

        if (!state || !data) return;

        const meta = { sequence: data.seqId };

        if (frame.action === "snapshot") {
            ctx.snapshot(state, asLevels(data.bids), asLevels(data.asks), meta);

            return;
        }

        if (frame.action !== "update" || !state.synced) return;

        if (data.prevSeqId !== state.sequence) {
            ctx.resync(
                state,
                `sequence gap prevSeqId=${data.prevSeqId} last=${state.sequence}`,
            );

            return;
        }

        ctx.delta(state, asLevels(data.bids), asLevels(data.asks), meta);
    },
};
