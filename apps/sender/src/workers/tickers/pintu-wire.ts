/**
 * Pintu Pro last-price wire format. Pure helpers for `tickers/pintu.ts`.
 *
 * `wss://centrifuge.pintu.pro/centrifuge` speaks the Centrifuge JSON protocol
 * without auth: `{"connect":{"name":"js"},"id":1}` then
 * `{"subscribe":{"channel":"market_tickers"},"id":2}`. A read may hold several
 * JSON replies separated by `\n`. The server ping is `{}` and wants `{}` back.
 *
 * `market_tickers` sends every Pro pair (~98) within ~3 s of the subscribe and
 * then deltas: `{"push":{"channel":"market_tickers","pub":{"data":{"data":
 * {"symbol":"BTC-IDR","c":"<last>",...}}}}}`.
 */
export const PINTU_WS_URL = "wss://centrifuge.pintu.pro/centrifuge";
export const PINTU_TICKER_CHANNEL = "market_tickers";

/** lister stores the Pro ticker as `market.exchangeSymbol`, same as the books. */
export const pintuPair = (symbol: string): string =>
    `${symbol.toUpperCase()}-IDR`;

export const encodeConnect = (id: number): string =>
    JSON.stringify({ connect: { name: "js" }, id });

export const encodeSubscribe = (id: number): string =>
    JSON.stringify({ subscribe: { channel: PINTU_TICKER_CHANNEL }, id });

export type PintuRead = {
    /** `BTC-IDR` -> last price. */
    prices: Map<string, number>;
    /** The server sent a `{}` ping and wants a `{}` back. */
    ping: boolean;
    /** Server-side errors (`{ error: { code, message } }`). */
    errors: string[];
};

type Reply = {
    push?: {
        channel?: string;
        pub?: { data?: { data?: { symbol?: unknown; c?: unknown } } };
    };
    error?: { code?: number; message?: string };
};

export function parseRead(raw: string): PintuRead {
    const read: PintuRead = { prices: new Map(), ping: false, errors: [] };
    for (const line of raw.split("\n")) {
        const textLine = line.trim();
        if (textLine.length === 0) continue;
        let reply: Reply;
        try {
            reply = JSON.parse(textLine) as Reply;
        } catch {
            continue;
        }
        if (typeof reply !== "object" || reply === null) continue;
        if (Object.keys(reply).length === 0) {
            read.ping = true;
            continue;
        }
        if (reply.error) {
            read.errors.push(
                `${reply.error.code ?? "?"} ${reply.error.message ?? ""}`.trim(),
            );
            continue;
        }
        if (reply.push?.channel !== PINTU_TICKER_CHANNEL) continue;
        const tick = reply.push.pub?.data?.data;
        if (typeof tick?.symbol !== "string") continue;
        const price = Number(tick.c);
        if (Number.isFinite(price) && price > 0) {
            read.prices.set(tick.symbol.toUpperCase(), price);
        }
    }
    return read;
}
