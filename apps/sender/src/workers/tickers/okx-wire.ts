/**
 * OKX v5 public `tickers` channel (`data[0].last` = last trade, snapshot on
 * subscribe, then pushed on change, at most every 100 ms). A bad instId is
 * rejected on its own, in an error frame that carries no `arg`: the message
 * names it as `instId:BTC-USDT` (code 60018). OKX allows 480 (un)subscribe
 * requests per hour per connection, so frames carry up to 100 args. The
 * heartbeat is the bare text `ping`, answered with `pong`.
 */
export const OKX_WS_URL = "wss://ws.okx.com:443/ws/v5/public";
export const OKX_ARGS_PER_FRAME = 100;

const INST_ID_RE = /instId:([A-Z0-9-]+)/;

export const pairFor = (symbol: string): string =>
    `${symbol.trim().toUpperCase()}-USDT`;

const args = (pairs: string[]) =>
    pairs.map((instId) => ({ channel: "tickers", instId }));

export const subscribeFrame = (pairs: string[]): string =>
    JSON.stringify({ op: "subscribe", args: args(pairs) });

export const unsubscribeFrame = (pairs: string[]): string =>
    JSON.stringify({ op: "unsubscribe", args: args(pairs) });

export type OkxTickerFrame =
    | { type: "tick"; pair: string; price: number }
    | { type: "rejected"; pair?: string; message: string }
    | { type: "other" };

type Raw = {
    event?: string;
    msg?: string;
    code?: string;
    arg?: { channel?: string; instId?: string };
    data?: Array<{ instId?: string; last?: string }>;
};

export function parseFrame(text: string): OkxTickerFrame {
    if (text === "pong") return { type: "other" };
    let raw: Raw;
    try {
        raw = JSON.parse(text) as Raw;
    } catch {
        return { type: "other" };
    }
    if (raw.event === "error") {
        const message = raw.msg ?? `error ${raw.code ?? ""}`.trim();
        const pair = raw.arg?.instId ?? message.match(INST_ID_RE)?.[1];
        return { type: "rejected", pair, message };
    }
    const tick = raw.data?.[0];
    if (
        raw.arg?.channel !== "tickers" ||
        !tick?.instId ||
        tick.last === undefined
    ) {
        return { type: "other" };
    }
    return { type: "tick", pair: tick.instId, price: Number(tick.last) };
}
