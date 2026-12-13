/**
 * Bitget v2 public spot `ticker` channel (`data[0].lastPr` = last trade,
 * snapshot on subscribe). A bad instId fails only its own arg
 * (`event:error`, code 30001, `arg.instId` set). Bitget allows 10 messages a
 * second per connection; frames carry up to 50 args. Heartbeat is the text
 * `ping` (answered `pong`).
 */
export const BITGET_WS_URL = "wss://ws.bitget.com/v2/ws/public";
export const BITGET_ARGS_PER_FRAME = 50;

export const pairFor = (symbol: string): string =>
    `${symbol.trim().toUpperCase()}USDT`;

const args = (pairs: string[]) =>
    pairs.map((instId) => ({ instType: "SPOT", channel: "ticker", instId }));

export const subscribeFrame = (pairs: string[]): string =>
    JSON.stringify({ op: "subscribe", args: args(pairs) });

export const unsubscribeFrame = (pairs: string[]): string =>
    JSON.stringify({ op: "unsubscribe", args: args(pairs) });

export type BitgetTickerFrame =
    | { type: "tick"; pair: string; price: number }
    | { type: "rejected"; pair?: string; message: string }
    | { type: "other" };

type Raw = {
    event?: string;
    code?: number;
    msg?: string;
    arg?: { channel?: string; instId?: string };
    data?: Array<{ instId?: string; lastPr?: string }>;
};

export function parseFrame(text: string): BitgetTickerFrame {
    if (text === "pong") return { type: "other" };
    let raw: Raw;
    try {
        raw = JSON.parse(text) as Raw;
    } catch {
        return { type: "other" };
    }
    if (raw.event === "error") {
        return {
            type: "rejected",
            pair: raw.arg?.instId,
            message: raw.msg ?? `error ${raw.code ?? ""}`.trim(),
        };
    }
    const tick = raw.data?.[0];
    if (
        raw.arg?.channel !== "ticker" ||
        !tick?.instId ||
        tick.lastPr === undefined
    ) {
        return { type: "other" };
    }
    return { type: "tick", pair: tick.instId, price: Number(tick.lastPr) };
}
