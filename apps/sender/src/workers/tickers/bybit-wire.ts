/**
 * Bybit v5 public spot `tickers.<SYMBOL>` (pushed ~every 50 ms while it moves,
 * snapshot on subscribe, `data.lastPrice` = last trade). At most 10 args per
 * subscribe frame, and ONE invalid topic fails the whole frame
 * (`{"success":false,"ret_msg":"Invalid symbol :[tickers.NOPEUSDT]","req_id"}`),
 * so the worker maps `req_id` -> topics and re-requests the valid rest.
 */
export const BYBIT_WS_URL = "wss://stream.bybit.com/v5/public/spot";
export const BYBIT_ARGS_PER_FRAME = 10;

const TOPIC_PREFIX = "tickers.";
const TOPIC_RE = /tickers\.([A-Z0-9]+)/g;

export const pairFor = (symbol: string): string =>
    `${symbol.trim().toUpperCase()}USDT`;
export const topicFor = (pair: string): string => `${TOPIC_PREFIX}${pair}`;

export function subscribeFrame(pairs: string[], reqId: string): string {
    return JSON.stringify({
        op: "subscribe",
        req_id: reqId,
        args: pairs.map(topicFor),
    });
}

export function unsubscribeFrame(pairs: string[]): string {
    return JSON.stringify({ op: "unsubscribe", args: pairs.map(topicFor) });
}

export const pingFrame = (): string => JSON.stringify({ op: "ping" });

export type BybitTickerFrame =
    | { type: "tick"; pair: string; price: number }
    | { type: "ack"; reqId?: string; ok: true }
    /** `invalid` are the pairs the server named; the rest of the frame was not applied. */
    | { type: "failed"; reqId?: string; invalid: string[]; message: string }
    | { type: "other" };

type Raw = {
    op?: string;
    success?: boolean;
    ret_msg?: string;
    req_id?: string;
    topic?: string;
    data?: { symbol?: string; lastPrice?: string };
};

export function parseFrame(text: string): BybitTickerFrame {
    let raw: Raw;
    try {
        raw = JSON.parse(text) as Raw;
    } catch {
        return { type: "other" };
    }
    if (raw.op !== undefined) {
        if (raw.op !== "subscribe") return { type: "other" };
        if (raw.success !== false)
            return { type: "ack", reqId: raw.req_id, ok: true };
        const message = raw.ret_msg ?? "subscribe failed";
        const invalid = [...message.matchAll(TOPIC_RE)].map(
            (match) => match[1]!,
        );
        return { type: "failed", reqId: raw.req_id, invalid, message };
    }
    if (
        !raw.topic?.startsWith(TOPIC_PREFIX) ||
        raw.data?.lastPrice === undefined
    ) {
        return { type: "other" };
    }
    return {
        type: "tick",
        pair: raw.topic.slice(TOPIC_PREFIX.length),
        price: Number(raw.data.lastPrice),
    };
}
