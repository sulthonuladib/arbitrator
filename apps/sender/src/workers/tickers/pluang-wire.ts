import type { PluangFrame } from "../pluang";

/**
 * Pluang last-price wire format. Pure helpers for `tickers/pluang.ts`; the
 * engine.io / socket.io framing (`decodeFrame`, `encodeRequest`, ...) comes
 * from `workers/pluang.ts`.
 *
 * Unlike the orderbook socket this one is `wss://socket.pluang.com` and is
 * UNSIGNED, but it wants `Origin: https://pluang.com`. Topics are
 * `asset_price:crypto:<TICKER>` (~2 pushes/s), payload
 * `{ currentPrice: { midPrice, buyBackPrice, sellPrice, ... }, success }`.
 * Pluang is a broker quoting a spread, not a trade feed, so `midPrice` is the
 * "last price". About 46 topics fit on one connection before the server
 * answers `rateLimitExceeded` per topic (the adapter caps a worker at 40).
 * An unknown ticker is accepted and simply never pushes.
 */
export const PLUANG_TICKER_SOCKET_URL =
    "wss://socket.pluang.com/socket.io/?EIO=4&transport=websocket";
export const PLUANG_ORIGIN = "https://pluang.com";
/** The web app subscribes 5 topics per frame. */
export const TOPICS_PER_FRAME = 5;

const TOPIC_PREFIX = "asset_price:crypto:";

export const priceTopic = (symbol: string): string =>
    `${TOPIC_PREFIX}${symbol.trim().toUpperCase()}`;

/** `asset_price:crypto:BTC` push -> `{ topic, price }` (midPrice). */
export function parsePrice(
    frame: PluangFrame,
): { topic: string; price: number } | undefined {
    if (frame.type !== "event" || !frame.topic.startsWith(TOPIC_PREFIX)) {
        return undefined;
    }
    const current = frame.payload.currentPrice as
        | { midPrice?: unknown }
        | undefined;
    const price = Number(current?.midPrice);
    if (!Number.isFinite(price) || price <= 0) return undefined;
    return { topic: frame.topic, price };
}
