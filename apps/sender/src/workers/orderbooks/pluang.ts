import { type SymbolSubscription, WorkerState } from "@arbitrator/contracts";
import { createLogger } from "@arbitrator/logger";
import WebSocket, { type RawData } from "ws";

import {
    API_HEADERS,
    cryptoCurrencyInfoUrl,
    decodeFrame,
    encodeNamespaceConnect,
    encodePong,
    encodeRequest,
    ORDERBOOK_TOPICS_PER_SOCKET,
    parseBook,
    parseCatalogue,
    parseTradingInfo,
    type PluangCatalogueCoin,
    rateLimitedTopic,
    socketUrl,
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

const RECONNECT_DELAY_MS = 2000;
/** `trading-info` is one request per coin; keep the boot burst small. */
const FETCH_CONCURRENCY = 8;
/** A topic bounced off this many connections is reported, not retried forever. */
const RATE_LIMIT_RETRY_LIMIT = 2;
/** One summary line for the coins Pluang publishes no book for. */
const SKIP_REPORT_DELAY_MS = 1000;

/**
 * One Pluang connection. The exchange caps a connection at
 * `ORDERBOOK_TOPICS_PER_SOCKET` orderbook topics, so a busy worker owns one
 * socket per four books (a live test held 87 sockets / 346 books in one
 * process).
 */
type SocketEntry = {
    ws: WebSocket;
    /** Channels this connection should be subscribed to. */
    channels: Set<string>;
    /** The socket.io namespace ack arrived, so events can be sent. */
    ready: boolean;
};

/** One worker thread's subscription to one ticker. */
type Wanted = {
    cmcId: number;
    state: "pending" | "active" | "unavailable";
};

/** ticker (`exchangeSymbol`) -> what the parent asked for. */
const WantedSymbols = new Map<string, Wanted>();
/** ticker -> resolved orderbook channel. */
const SymbolChannel = new Map<string, string>();
/** channel -> cmcId, for the event frames. */
const ChannelCmc = new Map<string, number>();
/** channel -> the connection that owns it. */
const ChannelSocket = new Map<string, SocketEntry>();
/** channel -> rejected-on-this-connection count. */
const RateLimitAttempts = new Map<string, number>();
/** ticker -> resolved channel promise (undefined = no book). */
const ResolvedChannels = new Map<string, Promise<string | undefined>>();
/** Symbols with no live book, reported as one summary line. */
const NoBook = new Set<string>();

const sockets = new Set<SocketEntry>();
let shuttingDown = false;
let connectedOnce = false;
let skipReportTimer: ReturnType<typeof setTimeout> | undefined;

const errorMessage = (error: unknown): string =>
    error instanceof Error ? error.message : String(error);

const ticker = (symbol: string): string => symbol.trim().toUpperCase();

/** Fetch JSON from Pluang's keyless API. */
async function fetchJson(url: string): Promise<unknown> {
    const response = await fetch(url, { headers: API_HEADERS });
    if (!response.ok) {
        throw new Error(`${url} failed: HTTP ${response.status}`);
    }
    return response.json();
}

/** One catalogue request per worker, shared by every symbol. */
let catalogue: Promise<Map<string, PluangCatalogueCoin>> | undefined;
function loadCatalogue(): Promise<Map<string, PluangCatalogueCoin>> {
    catalogue ??= fetchJson(cryptoCurrencyInfoUrl())
        .then(parseCatalogue)
        .catch((error: unknown) => {
            // A failed boot fetch must not kill the worker: the next ticker
            // retries instead of caching an empty universe.
            catalogue = undefined;
            throw error;
        });
    return catalogue;
}

/** Simple counting semaphore, so 100 symbols do not open 100 sockets at once. */
function createLimiter(limit: number) {
    let active = 0;
    const queue: Array<() => void> = [];
    const next = (): void => {
        if (active >= limit) return;
        const run = queue.shift();
        if (!run) return;
        active += 1;
        run();
    };
    return async function run<T>(task: () => Promise<T>): Promise<T> {
        await new Promise<void>((resolve) => {
            queue.push(resolve);
            next();
        });
        try {
            return await task();
        } finally {
            active -= 1;
            next();
        }
    };
}
const limit = createLimiter(FETCH_CONCURRENCY);

/**
 * Resolve a ticker to its orderbook channel.
 *
 * The channel is `one_second:crypto:order_book:<id>_<granularity>` and the
 * granularity is the coin's price step: a wrong step silently publishes
 * nothing, so `trading-info` carries the exact channel and it is never derived
 * from the ticker.
 *
 * `cryptoCurrencyInfo`'s `enableProMode` is the gate the web terminal itself
 * uses to render the order book, and it is exact: every one of the 346 pro
 * coins streams on its channel and all 295 non-pro coins (USDT-IDR included)
 * are silent on every topic shape. So the catalogue decides *whether* to
 * subscribe. `trading-info`'s `isTradable` is the order-ticket flag (126
 * non-pro coins are untradable but all 346 pro coins are tradable) and must
 * not gate the book; `hideOrderBook` is the page's own "book hidden" switch.
 */
function resolveChannel(symbol: string): Promise<string | undefined> {
    const cached = ResolvedChannels.get(symbol);
    if (cached) return cached;

    const pending = limit(async () => {
        try {
            const coins = await loadCatalogue();
            const coin = coins.get(symbol);
            if (!coin?.hasOrderBook) return undefined;

            const info = parseTradingInfo(
                await fetchJson(tradingInfoUrl(symbol)),
            );
            if (!info?.channel) return undefined;
            if (info.hideOrderBook) return undefined;
            return info.channel;
        } catch (error) {
            // Do not cache a transient API failure as "this coin has no book".
            ResolvedChannels.delete(symbol);
            const cmcId = WantedSymbols.get(symbol)?.cmcId;
            logger.error(
                `pluang channel lookup failed for ${symbol}: ${errorMessage(error)}`,
            );
            postError(
                `pluang channel lookup failed for ${symbol}: ${errorMessage(error)}`,
                cmcId === undefined ? undefined : [cmcId],
            );
            return undefined;
        }
    });

    ResolvedChannels.set(symbol, pending);
    return pending;
}

// ---------------------------------------------------------------------------
// Connection pool
// ---------------------------------------------------------------------------

function postConnectionState(): void {
    const ready = [...sockets].some((entry) => entry.ready);
    if (ready) {
        postState(threadId, exchange, WorkerState.Connected);
        connectedOnce = true;
        return;
    }
    if (sockets.size > 0) return;
    postState(
        threadId,
        exchange,
        connectedOnce ? WorkerState.Closed : WorkerState.Disconnected,
    );
}

function socketWithRoom(exclude?: SocketEntry): SocketEntry | undefined {
    for (const entry of sockets) {
        if (entry === exclude) continue;
        if (entry.channels.size < ORDERBOOK_TOPICS_PER_SOCKET) return entry;
    }
    return undefined;
}

function openSocket(initial: readonly string[] = []): SocketEntry {
    const entry: SocketEntry = {
        ws: new WebSocket(socketUrl()),
        channels: new Set(initial),
        ready: false,
    };
    sockets.add(entry);
    for (const channel of entry.channels) ChannelSocket.set(channel, entry);

    // Nothing on "open": the engine.io `open` frame arrives first and the
    // namespace connect + subscribes are sent from there.

    entry.ws.on("message", (raw: RawData) => {
        if (!sockets.has(entry)) return;
        try {
            handleFrame(entry, raw.toString());
        } catch (error) {
            // A bad frame must not crash the worker.
            logger.error(`pluang frame error: ${errorMessage(error)}`);
        }
    });

    entry.ws.on("close", (code) => {
        const known = sockets.delete(entry);
        for (const channel of entry.channels) {
            if (ChannelSocket.get(channel) === entry) {
                ChannelSocket.delete(channel);
            }
        }
        postConnectionState();
        // A socket we dropped on purpose (unsubscribed everything, shutdown, or
        // the rate-limit reshuffle) is not reconnected.
        if (!known || shuttingDown) return;
        logger.info(
            `socket closed code=${code}, reconnecting ${entry.channels.size} books in ${RECONNECT_DELAY_MS}ms`,
        );
        postState(threadId, exchange, WorkerState.Reconnecting);
        const channels = [...entry.channels];
        setTimeout(() => {
            if (shuttingDown) return;
            if (channels.length === 0) return;
            openSocket(channels);
        }, RECONNECT_DELAY_MS);
    });

    entry.ws.on("error", (error) => {
        if (!sockets.has(entry)) return;
        logger.error(`socket error: ${errorMessage(error)}`);
        postError(errorMessage(error));
        entry.ws.close();
    });

    return entry;
}

function send(entry: SocketEntry, frame: string): void {
    if (entry.ws.readyState === WebSocket.OPEN) entry.ws.send(frame);
}

function sendSubscribe(entry: SocketEntry, channels: readonly string[]): void {
    if (!entry.ready || channels.length === 0) return;
    send(entry, encodeRequest("subscribe", channels));
}

function attach(channel: string, exclude?: SocketEntry): void {
    if (ChannelSocket.has(channel)) return;
    const entry = socketWithRoom(exclude) ?? openSocket();
    entry.channels.add(channel);
    ChannelSocket.set(channel, entry);
    sendSubscribe(entry, [channel]);
}

function detach(channel: string): SocketEntry | undefined {
    const entry = ChannelSocket.get(channel);
    ChannelSocket.delete(channel);
    if (!entry) return undefined;
    entry.channels.delete(channel);
    send(entry, encodeRequest("unsubscribe", [channel]));
    return entry;
}

function closeIfEmpty(entry: SocketEntry | undefined): void {
    if (!entry || entry.channels.size > 0) return;
    sockets.delete(entry);
    entry.ws.close();
}

// ---------------------------------------------------------------------------
// Frames
// ---------------------------------------------------------------------------

function handleFrame(entry: SocketEntry, raw: string): void {
    const frame = decodeFrame(raw);

    switch (frame.type) {
        case "open":
            send(entry, encodeNamespaceConnect());
            return;
        case "namespace": {
            entry.ready = true;
            logger.info("socket open, subscribing");
            postConnectionState();
            sendSubscribe(entry, [...entry.channels]);
            return;
        }
        case "ping":
            send(entry, encodePong());
            return;
        case "connect-error":
            logger.error(`socket connect error: ${frame.message}`);
            postError(`pluang socket connect error: ${frame.message}`);
            entry.ws.close();
            return;
        case "event": {
            const limited = rateLimitedTopic(frame);
            if (limited !== undefined) {
                handleRateLimit(entry, limited);
                return;
            }
            handleEvent(frame.topic, frame.payload);
            return;
        }
        default:
            return;
    }
}

function handleEvent(topic: string, payload: Record<string, unknown>): void {
    const cmcId = ChannelCmc.get(topic);
    if (cmcId === undefined) return;

    const book = parseBook(payload);
    if (!book) return;
    publisher.publish({ cmcId, asks: book.asks, bids: book.bids });
}

/**
 * `rateLimitExceeded` names the one topic the connection refused. Move it to a
 * different connection; after `RATE_LIMIT_RETRY_LIMIT` bounces, report it.
 */
function handleRateLimit(entry: SocketEntry, channel: string): void {
    const cmcId = ChannelCmc.get(channel);
    if (cmcId === undefined) return;

    ChannelSocket.delete(channel);
    entry.channels.delete(channel);

    const attempts = (RateLimitAttempts.get(channel) ?? 0) + 1;
    RateLimitAttempts.set(channel, attempts);
    if (attempts > RATE_LIMIT_RETRY_LIMIT) {
        const symbol =
            [...SymbolChannel].find(([, value]) => value === channel)?.[0] ??
            channel;
        logger.error(
            `pluang rate limit rejected ${channel} ${attempts}x, giving up`,
        );
        postError(
            `pluang rate limit rejected ${channel} after ${attempts} attempts`,
            [cmcId],
        );
        SymbolChannel.delete(symbol);
        NoBook.add(symbol);
        postSubscribed([cmcId]);
        return;
    }

    logger.info(`rate limited on ${channel}, moving to a new connection`);
    attach(channel, entry);
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

function subscribe(symbols: SymbolSubscription[]): void {
    for (const item of symbols) {
        const symbol = ticker(item.symbol);
        const existing = WantedSymbols.get(symbol);
        if (existing && existing.state === "active") continue;
        WantedSymbols.set(symbol, { cmcId: item.cmcId, state: "pending" });
        void activate(symbol, item.cmcId);
    }
}

async function activate(symbol: string, cmcId: number): Promise<void> {
    const channel = SymbolChannel.get(symbol) ?? (await resolveChannel(symbol));

    const wanted = WantedSymbols.get(symbol);
    // Unsubscribed (or replaced) while the lookup was in flight.
    if (!wanted || wanted.cmcId !== cmcId) return;

    if (!channel) {
        wanted.state = "unavailable";
        NoBook.add(symbol);
        scheduleSkipReport();
        postSubscribed([cmcId]);
        return;
    }

    SymbolChannel.set(symbol, channel);
    ChannelCmc.set(channel, cmcId);
    wanted.state = "active";
    attach(channel);
    postSubscribed([cmcId]);
}

function scheduleSkipReport(): void {
    if (skipReportTimer) return;
    skipReportTimer = setTimeout(() => {
        skipReportTimer = undefined;
        if (NoBook.size === 0) return;
        const sample = [...NoBook].slice(0, 8).join(", ");
        logger.info(
            `pluang publishes no order book for ${NoBook.size} subscribed symbols (e.g. ${sample})`,
        );
        NoBook.clear();
    }, SKIP_REPORT_DELAY_MS);
}

function unsubscribe(symbols: SymbolSubscription[]): void {
    for (const item of symbols) {
        const symbol = ticker(item.symbol);
        WantedSymbols.delete(symbol);
        NoBook.delete(symbol);
        const channel = SymbolChannel.get(symbol);
        if (channel !== undefined) {
            SymbolChannel.delete(symbol);
            ChannelCmc.delete(channel);
            RateLimitAttempts.delete(channel);
            closeIfEmpty(detach(channel));
        }
        ResolvedChannels.delete(symbol);
    }
    postUnsubscribed(symbols.map((item) => item.cmcId));
}

onCommand((command) => {
    if (command.type === "subscribe") subscribe(command.symbols);
    if (command.type === "unsubscribe") unsubscribe(command.symbols);
    if (command.type === "shutdown") {
        shuttingDown = true;
        if (skipReportTimer) clearTimeout(skipReportTimer);
        for (const entry of sockets) entry.ws.close();
        sockets.clear();
        void publisher.close().finally(() => process.exit(0));
    }
});

subscribe(initialSymbols);
