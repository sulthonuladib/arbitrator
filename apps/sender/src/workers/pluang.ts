import { createHash } from "node:crypto";

import { type Static, Type } from "typebox";
import { Value } from "typebox/value";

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

export type PluangTradingInfo = {
    channel?: string;
    granularity?: number;
    tradable: boolean;
    proMode: boolean;
    hideOrderBook: boolean;
};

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

/** One `cryptoCurrencyInfo` row (all 641 live rows match, 2026-12-13). */
export const PluangCatalogueItemSchema = Type.Object({
    id: Type.Number(),
    symbol: Type.String(),
    currencyCode: Type.String(),
    shortName: Type.String(),
    enableProMode: Type.Boolean(),
});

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
