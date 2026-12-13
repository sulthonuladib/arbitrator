/**
 * Gate v4 `spot.tickers` (`result.last` = last trade). Pushes only on change
 * and sends NO snapshot on subscribe, so the worker seeds every pair from
 * `GET /api/v4/spot/tickers` (which doubles as the list of valid pairs) on each
 * (re)connect. One unknown pair fails the whole frame — verified live:
 * `{"event":"subscribe","payload":[...],"error":{"code":2,"message":"unknown
 * currency pair: NOPE_USDT"},"result":{"status":"fail"}}` and none of the
 * frame's pairs stream — so pairs are validated against the REST list first
 * and a failed frame is resent without the named pair.
 */
export const GATE_WS_URL = "wss://api.gateio.ws/ws/v4/";
export const GATE_TICKERS_URL = "https://api.gateio.ws/api/v4/spot/tickers";
export const GATE_PAIRS_PER_FRAME = 100;

const UNKNOWN_PAIR_RE = /unknown currency pair: ([A-Z0-9_]+)/g;

export const pairFor = (symbol: string): string =>
    `${symbol.trim().toUpperCase()}_USDT`;

const now = () => Math.floor(Date.now() / 1000);

export const subscribeFrame = (pairs: string[]): string =>
    JSON.stringify({
        time: now(),
        channel: "spot.tickers",
        event: "subscribe",
        payload: pairs,
    });

export const unsubscribeFrame = (pairs: string[]): string =>
    JSON.stringify({
        time: now(),
        channel: "spot.tickers",
        event: "unsubscribe",
        payload: pairs,
    });

export const pingFrame = (): string =>
    JSON.stringify({ time: now(), channel: "spot.ping" });

export type GateTickerFrame =
    | { type: "tick"; pair: string; price: number }
    /** A subscribe frame failed: `invalid` named by the server, `payload` the whole frame. */
    | { type: "failed"; invalid: string[]; payload: string[]; message: string }
    | { type: "other" };

type Raw = {
    channel?: string;
    event?: string;
    payload?: string[];
    error?: { code?: number; message?: string } | null;
    result?: { currency_pair?: string; last?: string; status?: string };
};

export function parseFrame(text: string): GateTickerFrame {
    let raw: Raw;
    try {
        raw = JSON.parse(text) as Raw;
    } catch {
        return { type: "other" };
    }
    if (raw.channel !== "spot.tickers") return { type: "other" };
    if (raw.event === "subscribe" && raw.error) {
        const message =
            raw.error.message ?? `error ${raw.error.code ?? ""}`.trim();
        return {
            type: "failed",
            invalid: [...message.matchAll(UNKNOWN_PAIR_RE)].map(
                (match) => match[1]!,
            ),
            payload: raw.payload ?? [],
            message,
        };
    }
    const result = raw.result;
    if (
        raw.event !== "update" ||
        !result?.currency_pair ||
        result.last === undefined
    ) {
        return { type: "other" };
    }
    return {
        type: "tick",
        pair: result.currency_pair,
        price: Number(result.last),
    };
}

/** `GET /spot/tickers` body -> pair -> last price (every quote; the caller filters). */
export function parseTickersRest(body: unknown): Map<string, number> {
    const out = new Map<string, number>();
    if (!Array.isArray(body)) return out;
    for (const row of body as Array<{
        currency_pair?: string;
        last?: string;
    }>) {
        if (row?.currency_pair) out.set(row.currency_pair, Number(row.last));
    }
    return out;
}
