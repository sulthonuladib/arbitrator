import { type SymbolSubscription, WorkerState } from "@arbitrator/contracts";
import { createLogger } from "@arbitrator/logger";
import type { Static, TSchema } from "typebox";
import { Value } from "typebox/value";
import WebSocket, { type RawData } from "ws";

import {
    bootstrap,
    createOrderbookPublisher,
    onCommand,
    postError,
    postState,
    postSubscribed,
    postUnsubscribed,
} from "../protocol";
import {
    type Book,
    bookFromPush,
    orderTopic,
    parseBook,
    parseCoinIds,
    parseFrame,
    type PhoenixFrame,
    RekuBookSchema,
    RekuCoinListSchema,
    replyStatus,
    REKU_API_URL,
    REKU_WS_URL,
    restSymbol,
} from "../reku";

const { exchange, threadId, symbols: initialSymbols } = bootstrap();

const logger = createLogger(`arbitrator/sender/worker/${exchange}-${threadId}`);
const publisher = await createOrderbookPublisher(exchange);

const RECONNECT_DELAY_MS = 2000;

/** Phoenix closes a socket that sends no heartbeat for 60 s. */
const HEARTBEAT_INTERVAL_MS = 30_000;

/**
 * At most one book per coin is forwarded to RabbitMQ per interval. Reku pushes
 * the full book on every change, so the latest one is kept and flushed on the
 * next tick (trailing), never dropped: a quiet book would otherwise stay stale.
 */
const SEND_INTERVAL_MS = 1000;

/** Minimum gap between two `/v2/price` refetches for unknown tickers. */
const COIN_IDS_REFRESH_MS = 60_000;
const HTTP_TIMEOUT_MS = 10_000;

/**
 * Reku's socket silently stops pushing some books while the connection stays
 * healthy (measured: XRP silent 8 min, BNB 6.6 min and LINK never pushed, all
 * while their REST book changed). A coin with no update (push or REST) for
 * this long is refetched over REST.
 */
const STALE_AFTER_MS = 30_000;
const STALE_CHECK_MS = 5000;

/** REST order book requests in flight at once (seeds and refreshes). */
const REST_CONCURRENCY = 4;

type TopicEntry = { cmcId: number; ticker: string };

/**
 * cmcIds the parent currently wants. Set synchronously on subscribe so an
 * unsubscribe that lands while the coin id table is loading wins.
 */
const Wanted = new Set<number>();

/** `order:<rekuId>` -> subscribed coin. */
const Topics = new Map<string, TopicEntry>();

/** Topics joined on the current connection -> their join ref. */
const Joined = new Map<string, string>();

/** Join ref -> topic, awaiting `phx_reply`. */
const PendingJoins = new Map<string, string>();

/** topic -> when its book last changed (push or REST). */
const UpdatedAt = new Map<string, number>();

/** topic -> when its last REST fetch started (backs off failing coins). */
const RefreshedAt = new Map<string, number>();

/** Topics waiting for, or in, a REST fetch. */
const RestQueue: string[] = [];
const RestInFlight = new Set<string>();

/** REST refreshes of silent books since the last summary line. */
let staleRefreshes = 0;

/** Latest unpublished book per topic. */
const Dirty = new Map<string, Book>();

let coinIds = new Map<string, number>();
let coinIdsLoadedAt = 0;
let coinIdsLoading: Promise<void> | undefined;

let socket: WebSocket | undefined;
let heartbeatTimer: ReturnType<typeof setInterval> | undefined;
let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
let shuttingDown = false;
let ref = 0;

const nextRef = (): string => String(++ref);

const errorMessage = (cause: unknown): string =>
    cause instanceof Error ? cause.message : String(cause);

/** GET Reku's public API and validate the body against `schema`. */
async function getJson<T extends TSchema>(
    path: string,
    schema: T,
): Promise<Static<T>> {
    const response = await fetch(`${REKU_API_URL}${path}`, {
        signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
    });

    if (!response.ok) throw new Error(`GET ${path} -> ${response.status}`);
    const body = await response.json();

    if (!Value.Check(schema, body)) {
        throw new Error(`GET ${path}: unexpected response`);
    }

    return body;
}

/** Load the ticker -> Reku coin id table, single-flight and rate limited. */
function loadCoinIds(force = false): Promise<void> {
    if (coinIdsLoading) return coinIdsLoading;

    if (!force && Date.now() - coinIdsLoadedAt < COIN_IDS_REFRESH_MS) {
        return Promise.resolve();
    }

    coinIdsLoading = getJson("/v2/price", RekuCoinListSchema)
        .then((coins) => {
            const ids = parseCoinIds(coins);

            if (ids.size === 0) throw new Error("/v2/price returned no coins");
            coinIds = ids;
            coinIdsLoadedAt = Date.now();
        })
        .catch((cause: unknown) => {
            logger.error(`coin id load failed: ${errorMessage(cause)}`);
        })
        .finally(() => {
            coinIdsLoading = undefined;
        });

    return coinIdsLoading;
}

function send(frame: unknown[]): void {
    if (socket?.readyState === WebSocket.OPEN) {
        socket.send(JSON.stringify(frame));
    }
}

function join(topic: string): void {
    if (socket?.readyState !== WebSocket.OPEN) return;

    if (Joined.has(topic) || [...PendingJoins.values()].includes(topic)) return;
    const joinRef = nextRef();
    PendingJoins.set(joinRef, topic);
    send([joinRef, joinRef, topic, "phx_join", {}]);
}

function leave(topic: string): void {
    const joinRef = Joined.get(topic);
    Joined.delete(topic);

    if (joinRef !== undefined)
        send([joinRef, nextRef(), topic, "phx_leave", {}]);
}

/** Queue a REST fetch of a topic's book (deduplicated, `REST_CONCURRENCY` at a time). */
function queueRest(topic: string): void {
    if (RestInFlight.has(topic) || RestQueue.includes(topic)) return;
    RestQueue.push(topic);
    drainRest();
}

function drainRest(): void {
    while (RestInFlight.size < REST_CONCURRENCY) {
        const topic = RestQueue.shift();

        if (topic === undefined) return;
        RestInFlight.add(topic);
        void fetchBook(topic).finally(() => {
            RestInFlight.delete(topic);
            drainRest();
        });
    }
}

/**
 * Fetch a book over REST: the seed after a join (the socket pushes only on
 * change, never on join) and the refresh of a book the socket went quiet on.
 */
async function fetchBook(topic: string): Promise<void> {
    const entry = Topics.get(topic);

    if (!entry) return;
    const startedAt = Date.now();
    RefreshedAt.set(topic, startedAt);

    try {
        const book = parseBook(
            await getJson(
                `/v2/orderbook?symbol=${encodeURIComponent(restSymbol(entry.ticker))}`,
                RekuBookSchema,
            ),
        );

        // Unsubscribed meanwhile, or a push newer than this request arrived.
        if (Topics.get(topic) !== entry) return;

        if ((UpdatedAt.get(topic) ?? 0) > startedAt) return;

        if (!book) {
            postError(`reku has no orderbook for ${entry.ticker}`, [
                entry.cmcId,
            ]);

            return;
        }

        UpdatedAt.set(topic, Date.now());
        Dirty.set(topic, book);
    } catch (error) {
        logger.warn(`orderbook ${entry.ticker} failed: ${errorMessage(error)}`);
    }
}

/** Refetch every subscribed book with no update for `STALE_AFTER_MS`. */
function refreshStale(): void {
    const now = Date.now();

    for (const topic of Topics.keys()) {
        const last = Math.max(
            UpdatedAt.get(topic) ?? 0,
            RefreshedAt.get(topic) ?? 0,
        );

        if (now - last < STALE_AFTER_MS) continue;
        staleRefreshes += 1;
        queueRest(topic);
    }
}

async function subscribe(symbols: SymbolSubscription[]): Promise<void> {
    if (symbols.length === 0) return;

    for (const item of symbols) Wanted.add(item.cmcId);

    const resolve = (item: SymbolSubscription) =>
        coinIds.get(item.symbol.toUpperCase());

    await loadCoinIds(coinIds.size === 0);

    if (symbols.some((item) => resolve(item) === undefined)) {
        // A coin listed after the table was loaded; refetch (rate limited).
        await loadCoinIds();
    }

    const missing: number[] = [];

    for (const item of symbols) {
        if (!Wanted.has(item.cmcId)) continue;
        const coinId = resolve(item);

        if (coinId === undefined) {
            missing.push(item.cmcId);
            continue;
        }

        const topic = orderTopic(coinId);
        Topics.set(topic, { cmcId: item.cmcId, ticker: item.symbol });
        join(topic);
    }

    if (missing.length > 0) {
        postError("reku has no coin id for these symbols", missing);
    }
}

function unsubscribe(symbols: SymbolSubscription[]): void {
    const cmcIds = new Set(symbols.map((item) => item.cmcId));

    for (const cmcId of cmcIds) Wanted.delete(cmcId);

    for (const [topic, entry] of Topics) {
        if (!cmcIds.has(entry.cmcId)) continue;
        Topics.delete(topic);
        Dirty.delete(topic);
        UpdatedAt.delete(topic);
        RefreshedAt.delete(topic);
        leave(topic);
    }

    postUnsubscribed([...cmcIds]);
}

function handleReply(frame: PhoenixFrame): void {
    const [joinRef] = frame;

    if (joinRef === null) return;
    const topic = PendingJoins.get(joinRef);

    if (topic === undefined) return;
    PendingJoins.delete(joinRef);

    const entry = Topics.get(topic);

    if (replyStatus(frame) !== "ok") {
        const detail = JSON.stringify(frame[4]);
        logger.error(`reku join ${topic} rejected: ${detail}`);
        postError(
            `reku join rejected for ${topic}: ${detail}`,
            entry ? [entry.cmcId] : undefined,
        );

        return;
    }

    Joined.set(topic, joinRef);

    // Unsubscribed while the join was in flight.
    if (!entry) {
        leave(topic);

        return;
    }

    postSubscribed([entry.cmcId]);
    queueRest(topic);
}

function handleMessage(raw: RawData): void {
    const frame = parseFrame(raw.toString());

    if (!frame) return;
    const [, , topic, event] = frame;

    if (event === "phx_reply") {
        handleReply(frame);

        return;
    }

    if (event === "phx_error" || event === "phx_close") {
        // The server dropped the channel; rejoin if we still want it.
        Joined.delete(topic);

        if (Topics.has(topic)) join(topic);

        return;
    }

    if (event !== "data" || !Topics.has(topic)) return;

    const book = bookFromPush(frame);

    if (!book) return;
    UpdatedAt.set(topic, Date.now());
    Dirty.set(topic, book);
}

function flush(): void {
    for (const [topic, book] of Dirty) {
        const entry = Topics.get(topic);

        if (entry) publisher.publish({ cmcId: entry.cmcId, ...book });
    }

    Dirty.clear();
}

function resetConnectionState(): void {
    clearInterval(heartbeatTimer);
    heartbeatTimer = undefined;
    Joined.clear();
    PendingJoins.clear();
}

function scheduleReconnect(): void {
    if (shuttingDown || reconnectTimer) return;
    logger.info(`socket closed, reconnecting in ${RECONNECT_DELAY_MS}ms`);
    postState(threadId, exchange, WorkerState.Reconnecting);
    reconnectTimer = setTimeout(() => {
        reconnectTimer = undefined;
        connect();
    }, RECONNECT_DELAY_MS);
}

function connect(): void {
    if (shuttingDown) return;

    const ws = new WebSocket(REKU_WS_URL);
    socket = ws;

    ws.on("open", () => {
        if (socket !== ws) return;
        resetConnectionState();
        logger.info("socket open, joining");
        postState(threadId, exchange, WorkerState.Connected);

        heartbeatTimer = setInterval(() => {
            send([null, nextRef(), "phoenix", "heartbeat", {}]);
        }, HEARTBEAT_INTERVAL_MS);

        // Channels do not survive a reconnect: rejoin (and reseed) everything.
        for (const topic of Topics.keys()) join(topic);
    });

    ws.on("message", (raw: RawData) => {
        if (socket !== ws) return;

        try {
            handleMessage(raw);
        } catch {
            // A bad frame must not crash the worker.
        }
    });

    ws.on("close", (code, reason) => {
        if (socket !== ws) return;
        resetConnectionState();
        logger.info(`socket closed code=${code} reason=${reason.toString()}`);
        postState(threadId, exchange, WorkerState.Closed);
        scheduleReconnect();
    });

    ws.on("error", (error) => {
        if (socket !== ws) return;
        logger.error(`socket error: ${errorMessage(error)}`);
        postError(errorMessage(error));
        ws.close();
    });
}

const flushTimer = setInterval(flush, SEND_INTERVAL_MS);
const staleTimer = setInterval(refreshStale, STALE_CHECK_MS);

const summaryTimer = setInterval(() => {
    if (staleRefreshes === 0) return;
    logger.info(
        `refetched ${staleRefreshes} silent books over REST in the last 5 min`,
    );
    staleRefreshes = 0;
}, 300_000);

onCommand(async (command) => {
    if (command.type === "subscribe") await subscribe(command.symbols);

    if (command.type === "unsubscribe") unsubscribe(command.symbols);

    if (command.type === "shutdown") {
        shuttingDown = true;
        clearInterval(flushTimer);
        clearInterval(staleTimer);
        clearInterval(summaryTimer);
        clearInterval(heartbeatTimer);
        clearTimeout(reconnectTimer);
        socket?.close();
        void publisher.close().finally(() => process.exit(0));
    }
});

connect();

void subscribe(initialSymbols);
