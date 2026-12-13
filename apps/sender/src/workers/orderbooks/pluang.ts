import { type SymbolSubscription, WorkerState } from "@arbitrator/contracts";
import { createLogger } from "@arbitrator/logger";
import { io, type Socket } from "socket.io-client";
import type { Static, TSchema } from "typebox";
import { Value } from "typebox/value";

import {
    API_HEADERS,
    cryptoCurrencyInfoUrl,
    ORDERBOOK_TOPICS_PER_SOCKET,
    parseBook,
    parseCatalogue,
    parseTradingInfo,
    PluangBookEventSchema,
    PluangCatalogueBodySchema,
    PluangRateLimitEventSchema,
    PluangTradingInfoBodySchema,
    type PluangCatalogueCoin,
    PLUANG_SOCKET_ORIGIN,
    RATE_LIMIT_EVENT,
    socketQuery,
    tradingInfoUrl,
} from "../pluang";
import {
    bootstrap,
    createOrderbookPublisher,
    onCommand,
    postError,
    postState,
    postSubscribed,
    postUnsubscribed,
} from "../protocol";

const { exchange, threadId, symbols: initialSymbols } = bootstrap();

const logger = createLogger(`arbitrator/sender/worker/${exchange}-${threadId}`);
const publisher = await createOrderbookPublisher(exchange);

/** `trading-info` is one request per coin; keep the boot burst small. */
const RESOLVE_CONCURRENCY = 8;

/** A failed channel lookup (network, 5xx) is retried after this long. */
const RESOLVE_RETRY_MS = 30_000;
const RECONNECT_DELAY_MS = 2000;

/**
 * One socket.io connection. Pluang caps a connection at
 * `ORDERBOOK_TOPICS_PER_SOCKET` orderbook topics, so a worker holds one per
 * four books. `socket.io-client` owns the handshake, heartbeat and reconnect;
 * the handshake query is re-signed before every attempt.
 */
type Connection = { socket: Socket; channels: Set<string> };

/** Pluang ticker (`exchangeSymbol`) -> cmcId. */
const TickerStore = new Map<string, number>();

/** ticker -> orderbook channel, for coins that have a book. */
const TickerChannel = new Map<string, string>();

/** channel -> cmcId, for the book events. */
const ChannelStore = new Map<string, number>();

/** channel -> the connection carrying it. */
const ChannelConnection = new Map<string, Connection>();
const Connections = new Set<Connection>();

let lastState: WorkerState | undefined;

const errorMessage = (cause: unknown): string =>
    cause instanceof Error ? cause.message : String(cause);

const tickerOf = (symbol: string): string => symbol.trim().toUpperCase();

/** GET Pluang's keyless API and validate the body against `schema`. */
async function fetchJson<T extends TSchema>(
    url: string,
    schema: T,
): Promise<Static<T>> {
    const response = await fetch(url, { headers: API_HEADERS });

    if (!response.ok) throw new Error(`HTTP ${response.status} for ${url}`);
    const body = await response.json();

    if (!Value.Check(schema, body)) {
        throw new Error(`unexpected response from ${url}`);
    }

    return body;
}

/** One catalogue request per worker; a failure is not cached. */
let catalogue: Promise<Map<string, PluangCatalogueCoin>> | undefined;

function loadCatalogue(): Promise<Map<string, PluangCatalogueCoin>> {
    catalogue ??= fetchJson(cryptoCurrencyInfoUrl(), PluangCatalogueBodySchema)
        .then(parseCatalogue)
        .catch((cause: unknown) => {
            catalogue = undefined;
            throw cause;
        });

    return catalogue;
}

/**
 * The orderbook channel for a ticker, or `undefined` when Pluang publishes no
 * book for it. Only `enableProMode` coins stream depth (every non-pro channel
 * is silent), and the channel's granularity must be the coin's exact price
 * step, so it is always taken from `trading-info` (see `../pluang`).
 */
async function resolveChannel(ticker: string): Promise<string | undefined> {
    const coin = (await loadCatalogue()).get(ticker);

    if (!coin?.hasOrderBook) return undefined;

    const info = parseTradingInfo(
        await fetchJson(tradingInfoUrl(ticker), PluangTradingInfoBodySchema),
    );

    if (!info.channel || info.hideOrderBook) return undefined;

    return info.channel;
}

/** Resolve tickers a few at a time and attach the ones that have a book. */
async function activate(tickers: string[]): Promise<void> {
    const queue = [...tickers];
    const noBook: string[] = [];
    const failed: string[] = [];

    const run = async (): Promise<void> => {
        for (let ticker = queue.shift(); ticker; ticker = queue.shift()) {
            try {
                const channel = await resolveChannel(ticker);
                const cmcId = TickerStore.get(ticker);

                // Unsubscribed while the lookup was in flight.
                if (cmcId === undefined) continue;

                if (!channel) {
                    noBook.push(ticker);
                    continue;
                }

                TickerChannel.set(ticker, channel);
                ChannelStore.set(channel, cmcId);
                attach(channel);
            } catch (error) {
                failed.push(ticker);
                logger.error(
                    `pluang channel lookup failed for ${ticker}: ${errorMessage(error)}`,
                );
            }
        }
    };

    await Promise.all(Array.from({ length: RESOLVE_CONCURRENCY }, run));

    if (noBook.length > 0) {
        logger.info(
            `pluang publishes no order book for ${noBook.length} symbols (e.g. ${noBook.slice(0, 8).join(", ")})`,
        );
    }

    if (failed.length > 0) {
        postError(
            `pluang channel lookup failed for ${failed.length} symbols, retrying`,
            failed.flatMap((ticker) => TickerStore.get(ticker) ?? []),
        );
        setTimeout(() => {
            void activate(failed.filter((ticker) => TickerStore.has(ticker)));
        }, RESOLVE_RETRY_MS);
    }

    updateState();
}

/**
 * Connected while every connection is up. A worker whose coins all lack a book
 * holds no connection and is idle, not closed: nothing is wrong with it.
 */
function updateState(): void {
    const state = [...Connections].every((conn) => conn.socket.connected)
        ? WorkerState.Connected
        : WorkerState.Reconnecting;

    if (state === lastState) return;
    lastState = state;
    postState(threadId, exchange, state);
}

function openConnection(): Connection {
    const socket = io(PLUANG_SOCKET_ORIGIN, {
        transports: ["websocket"],
        query: socketQuery(),
        forceNew: true,
        reconnectionDelay: RECONNECT_DELAY_MS,
    });

    const conn: Connection = { socket, channels: new Set() };
    Connections.add(conn);

    // The signature is bound to its timestamp: re-sign every attempt.
    socket.io.on("reconnect_attempt", () => {
        socket.io.opts.query = socketQuery();
    });

    socket.on("connect", () => {
        // Subscriptions do not survive a reconnect: replay this connection's.
        if (conn.channels.size > 0) {
            socket.emit("subscribe", { topics: [...conn.channels] });
        }

        updateState();
    });

    socket.on("disconnect", (reason) => {
        // Our own `disconnect()` (no books left, shutdown) is not reconnected.
        if (reason === "io client disconnect") return;
        logger.info(`socket disconnected (${reason}), reconnecting`);
        updateState();
    });

    socket.on("connect_error", (error) => {
        logger.error(`socket connect error: ${error.message}`);
    });

    // socket.io delivers event arguments untyped: each is checked before use.
    socket.onAny((topic: string, payload) => {
        if (topic === RATE_LIMIT_EVENT) {
            if (Value.Check(PluangRateLimitEventSchema, payload)) {
                handleRateLimit(conn, payload.topic);
            }

            return;
        }

        const cmcId = ChannelStore.get(topic);

        if (cmcId === undefined) return;

        if (!Value.Check(PluangBookEventSchema, payload)) return;
        // A push is the full top 10 once a second: publish it as is.
        const book = parseBook(payload);

        if (book) publisher.publish({ cmcId, ...book });
    });

    return conn;
}

function attach(channel: string): void {
    if (ChannelConnection.has(channel)) return;

    let conn = [...Connections].find(
        (item) => item.channels.size < ORDERBOOK_TOPICS_PER_SOCKET,
    );

    conn ??= openConnection();
    conn.channels.add(channel);
    ChannelConnection.set(channel, conn);

    if (conn.socket.connected) {
        conn.socket.emit("subscribe", { topics: [channel] });
    }

    updateState();
}

function detach(channel: string): void {
    const conn = ChannelConnection.get(channel);
    ChannelConnection.delete(channel);

    if (!conn) return;
    conn.channels.delete(channel);

    if (conn.channels.size > 0) {
        conn.socket.emit("unsubscribe", { topics: [channel] });

        return;
    }

    Connections.delete(conn);
    conn.socket.disconnect();
    updateState();
}

/**
 * The server refused a topic over the per-connection cap. The worker never
 * puts more than the cap on one connection, so this means the cap changed:
 * report it rather than reshuffle.
 */
function handleRateLimit(conn: Connection, channel: string): void {
    const cmcId = ChannelStore.get(channel);
    logger.error(`pluang rate limit refused ${channel}`);
    postError(
        `pluang refused ${channel}: more than ${ORDERBOOK_TOPICS_PER_SOCKET} books on one connection`,
        cmcId === undefined ? undefined : [cmcId],
    );

    if (ChannelConnection.get(channel) === conn) detach(channel);
}

function subscribe(symbols: SymbolSubscription[]): void {
    const tickers: string[] = [];

    for (const item of symbols) {
        const ticker = tickerOf(item.symbol);

        if (TickerStore.has(ticker)) continue;
        TickerStore.set(ticker, item.cmcId);
        tickers.push(ticker);
    }

    if (tickers.length > 0) void activate(tickers);

    if (symbols.length > 0) postSubscribed(symbols.map((item) => item.cmcId));
}

function unsubscribe(symbols: SymbolSubscription[]): void {
    for (const item of symbols) {
        const ticker = tickerOf(item.symbol);
        TickerStore.delete(ticker);
        const channel = TickerChannel.get(ticker);

        if (channel === undefined) continue;
        TickerChannel.delete(ticker);
        ChannelStore.delete(channel);
        detach(channel);
    }

    postUnsubscribed(symbols.map((item) => item.cmcId));
}

onCommand((command) => {
    if (command.type === "subscribe") subscribe(command.symbols);

    if (command.type === "unsubscribe") unsubscribe(command.symbols);

    if (command.type === "shutdown") {
        for (const conn of Connections) conn.socket.disconnect();
        Connections.clear();
        void publisher.close().finally(() => process.exit(0));
    }
});

updateState();

subscribe(initialSymbols);
