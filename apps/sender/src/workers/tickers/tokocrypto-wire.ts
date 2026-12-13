import {
    isStreamTicker,
    TOKOCRYSTO_LEGACY_WS_URL,
    TOKOCRYSTO_NEW_WS_URL,
} from "../tokocrypto";

/**
 * Tokocrypto last-price wire format. Pure helpers for `tickers/tokocrypto.ts`.
 *
 * IDR markets are split across two Binance-compatible hosts (see
 * `workers/tokocrypto.ts`); both serve `!miniTicker@arr`, an array of
 * `{ e: "24hrMiniTicker", s: "BTCIDR", c: <last> }` for the symbols that
 * changed in the last second, wrapped as `{ stream, data: [...] }` on
 * `/stream`. The legacy host also relays Binance global pairs (BTCUSDT,
 * ...TRY), so the worker keeps only the pairs it was asked for.
 *
 * Changed-only, so coins are seeded from
 * `GET www.tokocrypto.com/bapi/asset/v2/public/asset-service/product/get-products`
 * (`data: [{ s: "ADA_IDR", q: "IDR", c: <last>, st }]`), which lists every
 * IDR market and doubles as the "does this pair exist" check.
 */
export const TOKOCRYPTO_TICKER_HOSTS = [
    TOKOCRYSTO_LEGACY_WS_URL,
    TOKOCRYSTO_NEW_WS_URL,
] as const;
export const TOKOCRYPTO_PRODUCTS_URL =
    "https://www.tokocrypto.com/bapi/asset/v2/public/asset-service/product/get-products";
export const MINI_TICKER_ALL = "!miniTicker@arr";

/**
 * `BTC` -> `BTCIDR` (the `s` of a mini ticker), the same pair the orderbook
 * worker derives (`pairOf` in `workers/tokocrypto.ts`), upper-cased. A full
 * pair (`BTC_IDR`) is accepted. `undefined` for a ticker the stream alphabet
 * cannot hold.
 */
export function tokocryptoPair(symbol: string): string | undefined {
    if (!isStreamTicker(symbol)) return undefined;
    const normalized = symbol.toUpperCase().replace(/_/g, "");
    return normalized.endsWith("IDR") ? normalized : `${normalized}IDR`;
}

export const encodeSubscribe = (id: number): string =>
    JSON.stringify({ method: "SUBSCRIBE", params: [MINI_TICKER_ALL], id });

export type TokocryptoRead =
    | { type: "prices"; prices: Map<string, number> }
    | { type: "error"; message: string }
    | { type: "other" };

type Tick = { e?: unknown; s?: unknown; c?: unknown };

export function parseRead(raw: string): TokocryptoRead {
    let frame: unknown;
    try {
        frame = JSON.parse(raw);
    } catch {
        return { type: "other" };
    }
    if (typeof frame !== "object" || frame === null) return { type: "other" };
    const error = (frame as { error?: { code?: unknown; msg?: unknown } })
        .error;
    if (error) {
        return {
            type: "error",
            message:
                `${String(error.code ?? "?")} ${String(error.msg ?? "")}`.trim(),
        };
    }
    const ticks: unknown = Array.isArray(frame)
        ? frame
        : (frame as { data?: unknown }).data;
    if (!Array.isArray(ticks)) return { type: "other" };
    const prices = new Map<string, number>();
    for (const tick of ticks as Tick[]) {
        if (tick?.e !== "24hrMiniTicker" || typeof tick.s !== "string")
            continue;
        const price = Number(tick.c);
        if (Number.isFinite(price) && price > 0) prices.set(tick.s, price);
    }
    return { type: "prices", prices };
}

/** get-products body -> `BTCIDR` -> last, IDR markets only. */
export function parseProducts(body: unknown): Map<string, number> {
    const out = new Map<string, number>();
    const data = (body as { data?: unknown } | null)?.data;
    if (!Array.isArray(data)) return out;
    for (const product of data as Array<{
        s?: unknown;
        q?: unknown;
        c?: unknown;
    }>) {
        if (product?.q !== "IDR" || typeof product.s !== "string") continue;
        const price = Number(product.c);
        if (Number.isFinite(price) && price > 0) {
            out.set(product.s.replace(/_/g, "").toUpperCase(), price);
        }
    }
    return out;
}
