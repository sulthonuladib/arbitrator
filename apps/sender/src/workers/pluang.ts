import { createHash } from "node:crypto";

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
 * `{"message":"Signature is required"}`. The server pings every 25 s and
 * expects the engine.io pong.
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
export const PLUANG_SOCKET_URL =
    "wss://crypto-socket.pluang.com/socket.io/?EIO=4&transport=websocket";
export const PLUANG_QUOTE = "IDR";
/** Orderbook topics one connection may hold (a 5th gets rateLimitExceeded). */
export const ORDERBOOK_TOPICS_PER_SOCKET = 4;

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
 * The signed socket URL. A new signature is generated per connection: it is
 * bound to the timestamp, and a reconnect has a fresh one.
 */
export function socketUrl(now: Date = new Date()): string {
    const timestamp = socketTimestamp(now);
    const signature = socketSignature(timestamp);
    return (
        `${PLUANG_SOCKET_URL}` +
        `&x-signature=${signature}` +
        `&x-timestamp=${encodeURIComponent(timestamp)}`
    );
}

export const cryptoCurrencyInfoUrl = (): string =>
    `${PLUANG_API_URL}/api/v4/asset/cryptocurrency/web/cryptoCurrencyInfo`;

export const tradingInfoUrl = (symbol: string): string =>
    `${PLUANG_API_URL}/api/v4/asset/cryptocurrency/web/trading-info` +
    `?cryptocurrency=${encodeURIComponent(symbol.trim().toUpperCase())}`;

/** Pluang asks for the web terminal's origin; nothing else is required. */
export const API_HEADERS: Readonly<Record<string, string>> = {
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
// REST payloads
// ---------------------------------------------------------------------------

/** Parse `cryptoCurrencyInfo` into a ticker -> catalogue row map. */
export function parseCatalogue(
    body: unknown,
): Map<string, PluangCatalogueCoin> {
    const coins = new Map<string, PluangCatalogueCoin>();
    const data = (body as { data?: unknown })?.data;
    if (!Array.isArray(data)) return coins;

    for (const item of data as Array<Record<string, unknown>>) {
        const symbol =
            typeof item.symbol === "string"
                ? item.symbol.trim().toUpperCase()
                : "";
        const pluangId = item.id;
        if (!symbol || typeof pluangId !== "number") continue;
        if (coins.has(symbol)) continue;

        const quote =
            typeof item.currencyCode === "string"
                ? item.currencyCode.trim().toUpperCase()
                : "";
        const shortName =
            typeof item.shortName === "string"
                ? item.shortName.trim().toUpperCase()
                : "";
        if (quote !== PLUANG_QUOTE && !shortName.endsWith(`-${PLUANG_QUOTE}`)) {
            continue;
        }

        coins.set(symbol, {
            pluangId,
            symbol,
            // Only "pro mode" coins get a book: a non-pro channel never pushes.
            hasOrderBook: item.enableProMode === true,
        });
    }

    return coins;
}

/** Parse one `trading-info` response (`422` bodies carry no `data`). */
export function parseTradingInfo(body: unknown): PluangTradingInfo | undefined {
    const data = (body as { data?: unknown })?.data;
    if (typeof data !== "object" || data === null) return undefined;
    const info = data as Record<string, unknown>;

    const channel =
        typeof info.liveOrderBookChannel === "string"
            ? info.liveOrderBookChannel.trim()
            : "";
    const granularity = info.granularity;
    const step = Array.isArray(granularity)
        ? Number(granularity[0])
        : Number(granularity);

    return {
        ...(channel ? { channel } : {}),
        ...(Number.isFinite(step) ? { granularity: step } : {}),
        tradable: info.isTradable !== false,
        proMode: info.enableProMode === true,
        hideOrderBook: info.hideOrderBook === true,
    };
}

// ---------------------------------------------------------------------------
// socket.io / engine.io framing
// ---------------------------------------------------------------------------

export type PluangFrame =
    | { type: "open"; sid: string; pingInterval?: number }
    | { type: "namespace"; sid: string }
    | { type: "event"; topic: string; payload: Record<string, unknown> }
    | { type: "connect-error"; message: string }
    | { type: "ping" }
    | { type: "unknown"; raw: string };

/** Decode one engine.io v4 / socket.io v5 text frame. */
export function decodeFrame(raw: string): PluangFrame {
    if (raw === "2") return { type: "ping" };

    if (raw.startsWith("42")) {
        const parsed = parseJson(raw.slice(2));
        if (!Array.isArray(parsed)) return { type: "unknown", raw };
        const [topic, payload] = parsed as [unknown, unknown];
        if (typeof topic !== "string") return { type: "unknown", raw };
        return {
            type: "event",
            topic,
            payload:
                typeof payload === "object" && payload !== null
                    ? (payload as Record<string, unknown>)
                    : {},
        };
    }

    if (raw.startsWith("40")) {
        const parsed = parseJson(raw.slice(2));
        const sid =
            typeof parsed === "object" && parsed !== null
                ? String((parsed as { sid?: unknown }).sid ?? "")
                : "";
        return { type: "namespace", sid };
    }

    if (raw.startsWith("44")) {
        const parsed = parseJson(raw.slice(2));
        const message =
            typeof parsed === "object" && parsed !== null
                ? String((parsed as { message?: unknown }).message ?? "")
                : "";
        return { type: "connect-error", message: message || "connect error" };
    }

    if (raw.startsWith("0")) {
        const parsed = parseJson(raw.slice(1));
        const info =
            typeof parsed === "object" && parsed !== null
                ? (parsed as Record<string, unknown>)
                : {};
        const pingInterval = Number(info.pingInterval);
        return {
            type: "open",
            sid: String(info.sid ?? ""),
            ...(Number.isFinite(pingInterval) ? { pingInterval } : {}),
        };
    }

    return { type: "unknown", raw };
}

function parseJson(text: string): unknown {
    try {
        return JSON.parse(text);
    } catch {
        return undefined;
    }
}

/** socket.io CONNECT for the default namespace (sent after the engine opens). */
export const encodeNamespaceConnect = (): string => "40";

/** engine.io pong, the answer to the server's `2` ping. */
export const encodePong = (): string => "3";

/** `42["subscribe",{"topics":[...]}]` — Pluang's control event. */
export function encodeRequest(
    method: "subscribe" | "unsubscribe",
    topics: readonly string[],
): string {
    return `42${JSON.stringify([method, { topics: [...topics] }])}`;
}

/**
 * The topic named by a `rateLimitExceeded` event, when this frame is one. The
 * server answers per topic, so the caller can move that one topic to a fresh
 * connection instead of losing the whole batch.
 */
export function rateLimitedTopic(frame: PluangFrame): string | undefined {
    if (frame.type !== "event" || frame.topic !== "rateLimitExceeded") {
        return undefined;
    }
    const topic = frame.payload.topic;
    return typeof topic === "string" ? topic : undefined;
}

// ---------------------------------------------------------------------------
// Order book
// ---------------------------------------------------------------------------

/**
 * Pluang reports base quantity, and lister marks the exchange IDR-quoted, so
 * the receiver expects `[price, idr_notional]`.
 */
export function toLevel(row: unknown): Level | undefined {
    if (typeof row !== "object" || row === null) return undefined;
    const price = Number((row as { price?: unknown }).price);
    const quantity = Number((row as { quantity?: unknown }).quantity);
    if (!Number.isFinite(price) || !Number.isFinite(quantity)) return undefined;
    if (price <= 0 || quantity <= 0) return undefined;
    return [price, price * quantity];
}

/** Decode a full-book push (`{ asks, bids }`) from an orderbook event. */
export function parseBook(payload: Record<string, unknown>): Book | undefined {
    const asks = Array.isArray(payload.asks)
        ? payload.asks.map(toLevel)
        : undefined;
    const bids = Array.isArray(payload.bids)
        ? payload.bids.map(toLevel)
        : undefined;
    if (!asks || !bids) return undefined;

    const clean = (levels: Array<Level | undefined>): Level[] =>
        levels.filter((level): level is Level => level !== undefined);

    const book = { asks: clean(asks), bids: clean(bids) };
    if (book.asks.length === 0 || book.bids.length === 0) return undefined;
    return book;
}
