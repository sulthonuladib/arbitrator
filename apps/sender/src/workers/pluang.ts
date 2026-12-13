import { createHash } from "node:crypto";

import { type Static, Type } from "typebox";
import { Value } from "typebox/value";

/**
 * Pluang (lister slug `pluang`) wire format. Pure helpers only, so they can be
 * tested without spawning the worker (`orderbooks/pluang.ts`).
 *
 * Pluang is not on CMC; its markets are created by cmc-collector's `--pluang`
 * scan, which stores Pluang's own ticker as `market.exchangeSymbol`.
 *
 * Keyless REST (found in the trade page's bundle):
 * - `GET api-pluang.pluang.com/api/v4/asset/cryptocurrency/web/
 *   cryptoCurrencyInfo` — every IDR market in one request: ticker, Pluang's
 *   internal crypto id, and `enableProMode`, which is the order book flag.
 * - `GET .../trading-info?cryptocurrency=<TICKER>` — the exact orderbook
 *   channel and price step for one coin.
 *
 * `wss://crypto-socket.pluang.com/socket.io/` speaks engine.io v4 + socket.io
 * v5 and is public but **signed**: the query string must carry
 * `x-timestamp` (`YYYY-MM-DD HH:MM:SS`, UTC) and `x-signature`, the SHA-256 of
 * `socket-service-<secret>-<timestamp>` (the secret ships in the web bundle).
 * Without them the server answers socket.io CONNECT_ERROR
 * `{"message":"Signature is required"}`. The worker connects with
 * `socket.io-client`, which handles the handshake, heartbeat and reconnects.
 *
 * Topics are `one_second:crypto:order_book:<cryptoId>_<granularity>`. The
 * granularity is the coin's price step and is **required**: `_1` works for a
 * coin whose step is 1 and for BTC, but a coin quoted at 0.001 (XRP, most
 * alts) or 0.000001 (PEPE, SHIB) publishes nothing at a wrong step. So the
 * channel is always taken from `trading-info`, never derived from the ticker.
 *
 * Each push is the **full top 10 levels per side** (no deltas, no sequence)
 * about once a second, `{ bids: [{ price, quantity }], asks: [...] }`, where
 * `quantity` is base units. lister marks Pluang as IDR-quoted, so the receiver
 * expects `[price, idr_notional]`: price * quantity.
 *
 * A connection carries at most **4 orderbook topics**; the 5th is answered
 * with the socket.io event `rateLimitExceeded` and its `topic`, and no data
 * ever arrives for it (the limit is per connection, not per signature/IP).
 *
 * **Only "pro mode" coins have depth.** `trading-info` returns a channel for
 * all 641 IDR markets, but a subscribe to a non-pro channel never produces a
 * frame: all 346 `enableProMode` channels streamed and all 295 non-pro ones
 * were silent (every channel tried on its own connection). USDT-IDR is one of
 * them, and the web terminal says so itself — its Order Book tab renders
 * "Order Book tidak tersedia untuk USDT". USDT has no depth anywhere: the
 * `crypto:bid_ask:<id>` topic on `wss://socket.pluang.com` is pro-only too, the
 * order socket (`pluang-orders-socket-service.pluang.com`) needs an access
 * token and carries the user's own orders, and there is no REST book endpoint.
 * All a non-pro coin publishes is a scalar quote on `crypto:price:<TICKER>`
 * (`buyBackPrice` / `sellPrice` / `midPrice`, no size), which is not a book.
 */

export const PLUANG_API_URL = "https://api-pluang.pluang.com";

/** socket.io origin; `socket.io-client` adds `/socket.io/?EIO=4&transport=websocket`. */
export const PLUANG_SOCKET_ORIGIN = "https://crypto-socket.pluang.com";
export const PLUANG_QUOTE = "IDR";

/** Orderbook topics one connection may hold (a 5th gets rateLimitExceeded). */
export const ORDERBOOK_TOPICS_PER_SOCKET = 4;

/** The event the server answers a topic over the per-connection cap with. */
export const RATE_LIMIT_EVENT = "rateLimitExceeded";

/** `rateLimitExceeded` names the one topic the connection refused. */
export const PluangRateLimitEventSchema = Type.Object({ topic: Type.String() });

const SOCKET_SECRET = "952Smyxue8SUDjoneqH3";

export type Level = [price: number, idrNotional: number];

export type Book = { asks: Level[]; bids: Level[] };

/** One `cryptoCurrencyInfo` row, trimmed to what the worker needs. */
export type PluangCatalogueCoin = {
    pluangId: number;
    symbol: string;
    hasOrderBook: boolean;
};

/**
 * The `data` object of `trading-info?cryptocurrency=<TICKER>`.
 *
 * `channel` exists for every coin, so it says nothing about depth: `proMode`
 * must be true for frames to arrive. `tradable` is the order-ticket flag (it
 * does not gate the book) and `hideOrderBook` is the page's own switch.
 */
export type PluangTradingInfo = {
    channel?: string;
    granularity?: number;
    tradable: boolean;
    proMode: boolean;
    hideOrderBook: boolean;
};

// ---------------------------------------------------------------------------
// Signed socket URL
// ---------------------------------------------------------------------------

/** `2026-12-10 07:58:43`: the exact timestamp format the signature covers. */
export function socketTimestamp(now: Date = new Date()): string {
    return now.toISOString().replace("T", " ").slice(0, 19);
}

/** SHA-256 of `socket-service-<secret>-<timestamp>`, as the web bundle does. */
export function socketSignature(
    timestamp: string,
    secret: string = SOCKET_SECRET,
): string {
    return createHash("sha256")
        .update(`socket-service-${secret}-${timestamp}`)
        .digest("hex");
}

/**
 * The signed handshake query. It is bound to the timestamp, so every
 * connection (and every reconnect) needs a fresh one.
 */
export function socketQuery(now: Date = new Date()) {
    const timestamp = socketTimestamp(now);

    return {
        "x-signature": socketSignature(timestamp),
        "x-timestamp": timestamp,
    };
}

export const cryptoCurrencyInfoUrl = (): string =>
    `${PLUANG_API_URL}/api/v4/asset/cryptocurrency/web/cryptoCurrencyInfo`;

export const tradingInfoUrl = (symbol: string): string =>
    `${PLUANG_API_URL}/api/v4/asset/cryptocurrency/web/trading-info` +
    `?cryptocurrency=${encodeURIComponent(symbol.trim().toUpperCase())}`;

/** Pluang asks for the web terminal's origin; nothing else is required. */
export const API_HEADERS = {
    accept: "application/json, text/plain, */*",
    origin: "https://trade.pluang.com",
    referer: "https://trade.pluang.com/trade/USDT-IDR",
    "x-platform": "desktop-web",
};

/** `one_second:crypto:order_book:<id>_<granularity>`. */
export const orderBookTopic = (
    pluangId: number,
    granularity: number | string,
): string => `one_second:crypto:order_book:${pluangId}_${granularity}`;

// ---------------------------------------------------------------------------
// REST payloads (validated at the fetch: `Value.Check` against these schemas)
// ---------------------------------------------------------------------------

/** One `cryptoCurrencyInfo` row (all 641 live rows match, 2026-12-13). */
export const PluangCatalogueItemSchema = Type.Object({
    id: Type.Number(),
    symbol: Type.String(),
    currencyCode: Type.String(),
    shortName: Type.String(),
    enableProMode: Type.Boolean(),
});

/**
 * `cryptoCurrencyInfo`. Rows stay unchecked here and are checked one by one,
 * so a single odd row is skipped instead of failing the whole catalogue.
 */
export const PluangCatalogueBodySchema = Type.Object({
    data: Type.Array(Type.Unknown()),
});

/** `trading-info?cryptocurrency=<TICKER>`; an unknown ticker is a 422 without `data`. */
export const PluangTradingInfoBodySchema = Type.Object({
    data: Type.Object({
        liveOrderBookChannel: Type.Optional(Type.String()),
        granularity: Type.Optional(
            Type.Union([Type.Array(Type.Number()), Type.Number()]),
        ),
        isTradable: Type.Optional(Type.Boolean()),
        enableProMode: Type.Optional(Type.Boolean()),
        hideOrderBook: Type.Optional(Type.Boolean()),
    }),
});

export type PluangCatalogueBody = Static<typeof PluangCatalogueBodySchema>;

export type PluangTradingInfoBody = Static<typeof PluangTradingInfoBodySchema>;

/** Map `cryptoCurrencyInfo` to ticker -> catalogue row (IDR markets only). */
export function parseCatalogue(
    body: PluangCatalogueBody,
): Map<string, PluangCatalogueCoin> {
    const coins = new Map<string, PluangCatalogueCoin>();

    for (const item of body.data) {
        if (!Value.Check(PluangCatalogueItemSchema, item)) continue;
        const symbol = item.symbol.trim().toUpperCase();

        if (!symbol || coins.has(symbol)) continue;
        const quote = item.currencyCode.trim().toUpperCase();
        const shortName = item.shortName.trim().toUpperCase();

        if (quote !== PLUANG_QUOTE && !shortName.endsWith(`-${PLUANG_QUOTE}`)) {
            continue;
        }

        coins.set(symbol, {
            pluangId: item.id,
            symbol,
            // Only "pro mode" coins get a book: a non-pro channel never pushes.
            hasOrderBook: item.enableProMode,
        });
    }

    return coins;
}

/** The book channel and flags of one coin. */
export function parseTradingInfo(
    body: PluangTradingInfoBody,
): PluangTradingInfo {
    const info = body.data;
    const channel = info.liveOrderBookChannel?.trim();

    const step = Array.isArray(info.granularity)
        ? info.granularity[0]
        : info.granularity;

    return {
        channel: channel || undefined,
        granularity: Number.isFinite(step) ? step : undefined,
        tradable: info.isTradable !== false,
        proMode: info.enableProMode === true,
        hideOrderBook: info.hideOrderBook === true,
    };
}

// ---------------------------------------------------------------------------
// Order book
// ---------------------------------------------------------------------------

export const PluangLevelSchema = Type.Object({
    price: Type.Number(),
    quantity: Type.Number(),
});

/** A book event's payload; levels are checked one by one (a bad one is dropped). */
export const PluangBookEventSchema = Type.Object({
    bids: Type.Array(Type.Unknown()),
    asks: Type.Array(Type.Unknown()),
});

export type PluangLevel = Static<typeof PluangLevelSchema>;

export type PluangBookEvent = Static<typeof PluangBookEventSchema>;

/**
 * Pluang reports base quantity, and lister marks the exchange IDR-quoted, so
 * the receiver expects `[price, idr_notional]`.
 */
export function toLevel(row: PluangLevel): Level | undefined {
    const { price, quantity } = row;

    if (!Number.isFinite(price) || !Number.isFinite(quantity)) return undefined;

    if (price <= 0 || quantity <= 0) return undefined;

    return [price, price * quantity];
}

function toLevels(rows: PluangBookEvent["bids"]): Level[] {
    const levels: Level[] = [];

    for (const row of rows) {
        if (!Value.Check(PluangLevelSchema, row)) continue;
        const level = toLevel(row);

        if (level) levels.push(level);
    }

    return levels;
}

/** Decode a full-book push; `undefined` when either side is empty. */
export function parseBook(payload: PluangBookEvent): Book | undefined {
    const book = { asks: toLevels(payload.asks), bids: toLevels(payload.bids) };

    if (book.asks.length === 0 || book.bids.length === 0) return undefined;

    return book;
}
