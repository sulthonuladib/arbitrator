import { INDODAX_SUBSCRIBE_PAIR_ID_BY_CMC_ID } from "../orderbooks/indodax-symbols";

/**
 * Indodax last-price wire format. Pure helpers for `tickers/indodax.ts`.
 *
 * `wss://ws3.indodax.com/ws/` is Centrifugo (JSON, newline-separated replies)
 * with the static public token the orderbook worker also uses. The
 * `market:summary-24h` channel carries every IDR market, one row per trade:
 * `[pairId, ts, last, low, high, open24h, volIdr, volBase]`, `pairId` without
 * the underscore (`btcidr`). It is delta-only (no snapshot on subscribe), so a
 * coin is seeded from `GET indodax.com/api/ticker_all` (`tickers: { btc_idr:
 * { last } }`), which lists every market and doubles as the "does this pair
 * exist" check.
 */
export const INDODAX_WS_URL = "wss://ws3.indodax.com/ws/";
export const INDODAX_TICKER_ALL_URL = "https://indodax.com/api/ticker_all";
export const INDODAX_SUMMARY_CHANNEL = "market:summary-24h";
// Static token published by Indodax in the market data docs.
export const INDODAX_TOKEN =
    "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJleHAiOjE5NDY2MTg0MTV9.UR1lBM6Eqh0yWz-PVirw1uPCxe60FdchR8eNVdsskeo";

export type PairPrice = { pair: string; price: number };

const fallbackPairId = (symbol: string): string => {
    const base = symbol.toLowerCase().replace(/_/g, "");
    return base.endsWith("idr") ? base : `${base}idr`;
};

/**
 * Pair ids that may carry this coin, primary first. The primary id is the one
 * the orderbook worker subscribes (`indodax-symbols.ts`, else `<ticker>idr`).
 * Renamed markets stream under the old id but `ticker_all` lists the new one
 * (AAVE: `lendidr` on the socket table, `aave_idr` in REST), so `<ticker>idr`
 * is accepted as an alias too.
 */
export function pairIdsFor(cmcId: number, symbol: string): string[] {
    const fallback = fallbackPairId(symbol);
    const primary = INDODAX_SUBSCRIBE_PAIR_ID_BY_CMC_ID[cmcId] ?? fallback;
    return primary === fallback ? [primary] : [primary, fallback];
}

export const encodeConnect = (id: number): string =>
    JSON.stringify({ params: { token: INDODAX_TOKEN }, id });

export const encodeSubscribe = (id: number): string =>
    JSON.stringify({
        method: 1,
        params: { channel: INDODAX_SUMMARY_CHANNEL },
        id,
    });

export const encodePing = (id: number): string =>
    JSON.stringify({ method: 7, id });

type SummaryReply = {
    result?: { channel?: string; data?: { data?: unknown } };
};

/** Every `[pairId, last]` in one websocket read (may hold several replies). */
export function parseSummary(raw: string): PairPrice[] {
    const out: PairPrice[] = [];
    for (const line of raw.split("\n")) {
        const text = line.trim();
        if (text.length === 0) continue;
        let reply: SummaryReply;
        try {
            reply = JSON.parse(text) as SummaryReply;
        } catch {
            continue;
        }
        if (reply.result?.channel !== INDODAX_SUMMARY_CHANNEL) continue;
        const rows = reply.result.data?.data;
        if (!Array.isArray(rows)) continue;
        for (const row of rows) {
            if (!Array.isArray(row) || typeof row[0] !== "string") continue;
            const price = Number(row[2]);
            if (Number.isFinite(price) && price > 0) {
                out.push({ pair: row[0], price });
            }
        }
    }
    return out;
}

/** `ticker_all` body -> pairId (`btcidr`) -> last. IDR markets only. */
export function parseTickerAll(body: unknown): Map<string, number> {
    const out = new Map<string, number>();
    const tickers = (body as { tickers?: unknown } | null)?.tickers;
    if (typeof tickers !== "object" || tickers === null) return out;
    for (const [key, value] of Object.entries(tickers)) {
        if (!key.endsWith("_idr")) continue;
        const price = Number((value as { last?: unknown } | null)?.last);
        if (Number.isFinite(price) && price > 0) {
            out.set(key.replace(/_/g, ""), price);
        }
    }
    return out;
}
