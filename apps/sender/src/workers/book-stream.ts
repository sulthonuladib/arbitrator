import {
    type JsonObject,
    type SymbolSubscription,
    WorkerState,
} from "@arbitrator/contracts";
import { createLogger } from "@arbitrator/logger";
import WebSocket, { type RawData } from "ws";

import { LatestSender } from "./latest-sender";
import { isCrossed, LocalOrderbook, type RawLevel } from "./local-orderbook";
import {
    bootstrap,
    createOrderbookPublisher,
    onCommand,
    type OrderbookUpdate,
    postError,
    postStalled,
    postState,
    postSubscribed,
    postUnsubscribed,
} from "./protocol";
import { ResyncQueue } from "./resync-queue";

/** Levels published per side. */
const PUBLISH_DEPTH = 50;

/** Re-request a symbol whose snapshot has not arrived after this long. */
const SNAPSHOT_TIMEOUT_MS = 15_000;

/** Stop re-requesting after this many attempts (until the next reconnect). */
const MAX_SNAPSHOT_ATTEMPTS = 3;

const WATCHDOG_INTERVAL_MS = 5000;
const RECONNECT_BASE_DELAY_MS = 2000;
const RECONNECT_MAX_DELAY_MS = 30_000;

export type BookState = {
    /** Exchange-side key: OKX/Bitget instId, Bybit topic. */
    key: string;
    cmcId: number;
    book: LocalOrderbook;
    /** True once a snapshot was applied on the current subscription. */
    synced: boolean;
    /** Exchange sequence of the last applied frame, when the exchange has one. */
    sequence?: number;

    snapshotCrossed: boolean;
    /** When the current subscribe went out; drives the snapshot watchdog. */
    requestedAt?: number;
    /** Subscribe requests without a snapshot since the last one arrived. */
    attempts: number;
    /** The exchange refused the subscription; not retried until reconnect. */
    rejected: boolean;
    /** `subscribed` was reported to the parent for this symbol. */
    announced: boolean;
};

export type FrameMeta = { sequence?: number };

export type BookStreamContext = {
    get(key: string): BookState | undefined;
    /** Replace the book from a snapshot frame. */
    snapshot(
        state: BookState,
        bids: readonly RawLevel[],
        asks: readonly RawLevel[],
        meta?: FrameMeta,
    ): void;
    /** Merge an incremental update. Ignored until the snapshot arrived. */
    delta(
        state: BookState,
        bids: readonly RawLevel[],
        asks: readonly RawLevel[],
        meta?: FrameMeta,
    ): void;
    /** Drop the local book and fetch a fresh snapshot. */
    resync(state: BookState, reason: string): void;
    /** The exchange refused the subscription for `key`. */
    reject(key: string, message: string): void;

    retry(key: string): void;
    /** An exchange error not tied to a known symbol. */
    error(message: string): void;
};

/** A frame to send: a string goes out raw (`"ping"`), an object as JSON. */
export type OutboundFrame = string | JsonObject;

export const isRawFrame = (frame: OutboundFrame): frame is string =>
    typeof frame === "string";

export type BookStreamAdapter = {
    url: string;
    /** Lister symbol (`BTC`) -> exchange key (`BTC-USDT`, `orderbook.50.BTCUSDT`). */
    keyForSymbol(symbol: string): string;
    subscribeFrame(keys: string[]): OutboundFrame;
    unsubscribeFrame(keys: string[]): OutboundFrame;
    /** Max keys per (un)subscribe frame. */
    batchSize: number;
    /** Levels per side the exchange maintains for the channel. */
    maxDepth: number;
    /** Minimum gap between outbound frames on one connection. */
    sendIntervalMs: number;
    /** Keepalive frame (a string is sent raw, anything else as JSON). */
    ping: { intervalMs: number; frame: OutboundFrame };
    /** Reconnect if nothing (data or pong) arrives for this long. */
    idleTimeoutMs: number;
    handleFrame(text: string, ctx: BookStreamContext): void;
};

const toPair = (level: { price: number; size: number }): [number, number] => [
    level.price,
    level.size,
];

function chunk<T>(items: T[], size: number): T[][] {
    const chunks: T[][] = [];

    for (let index = 0; index < items.length; index += size) {
        chunks.push(items.slice(index, index + size));
    }

    return chunks;
}

function rawToText(raw: RawData): string {
    if (Buffer.isBuffer(raw)) return raw.toString("utf8");

    if (raw instanceof ArrayBuffer) return Buffer.from(raw).toString("utf8");

    return Buffer.concat(raw).toString("utf8");
}

const describe = (cause: unknown) =>
    cause instanceof Error ? cause.message : String(cause);

export async function runBookStream(adapter: BookStreamAdapter): Promise<void> {
    const { exchange, threadId, symbols: initialSymbols } = bootstrap();

    const logger = createLogger(
        `arbitrator/sender/worker/${exchange}-${threadId}`,
    );

    const publisher = await createOrderbookPublisher(exchange);
    const sender = new LatestSender(publisher);

    /** exchange key -> per-symbol state. */
    const Books = new Map<string, BookState>();

    /** Coins waiting for their next unsubscribe + subscribe. */
    const resyncs = new ResyncQueue({
        onBatch: resubscribe,
        log: (message) => logger.warn(message),
    });

    let socket: WebSocket | undefined;
    let shuttingDown = false;
    let reconnectAttempt = 0;
    let lastMessageAt = 0;
    let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
    let pingTimer: ReturnType<typeof setInterval> | undefined;
    let watchdogTimer: ReturnType<typeof setInterval> | undefined;

    // --- outbound, paced per connection -----------------------------------

    let outbound: string[] = [];
    let drainTimer: ReturnType<typeof setTimeout> | undefined;

    const isOpen = () => socket?.readyState === WebSocket.OPEN;

    function drain(): void {
        if (drainTimer || !isOpen()) return;
        const frame = outbound.shift();

        if (frame === undefined) return;
        socket?.send(frame);
        drainTimer = setTimeout(() => {
            drainTimer = undefined;
            drain();
        }, adapter.sendIntervalMs);
    }

    function enqueue(frame: OutboundFrame): void {
        if (!isOpen()) return;
        outbound.push(isRawFrame(frame) ? frame : JSON.stringify(frame));
        drain();
    }

    function resetOutbound(): void {
        outbound = [];
        clearTimeout(drainTimer);
        drainTimer = undefined;
    }

    // --- per-symbol state --------------------------------------------------

    function resetBook(state: BookState): void {
        state.synced = false;
        state.sequence = undefined;
        state.snapshotCrossed = false;
        state.requestedAt = undefined;
        state.book.clear();
    }

    /** Forget these books; each coin counts as live again when it publishes. */
    function dropBooks(states: BookState[]): void {
        const stalled: number[] = [];

        for (const state of states) {
            if (state.synced) stalled.push(state.cmcId);
            resetBook(state);
        }

        postStalled(stalled);
    }

    function requestSubscribe(states: BookState[]): void {
        if (states.length === 0 || !isOpen()) return;
        const now = Date.now();

        for (const state of states) {
            state.requestedAt = now;
            state.attempts += 1;
        }

        for (const keys of chunk(
            states.map((state) => state.key),
            adapter.batchSize,
        )) {
            enqueue(adapter.subscribeFrame(keys));
        }
    }

    function requestUnsubscribe(keys: string[]): void {
        if (keys.length === 0 || !isOpen()) return;

        for (const batch of chunk(keys, adapter.batchSize)) {
            enqueue(adapter.unsubscribeFrame(batch));
        }
    }

    function resubscribe(keys: string[]): void {
        const states = keys.flatMap((key) => Books.get(key) ?? []);

        requestUnsubscribe(states.map((state) => state.key));
        requestSubscribe(states);
    }

    /** The book to publish; nothing while it is unsynced, empty or crossed. */
    function readUpdate(state: BookState): OrderbookUpdate | undefined {
        if (!state.synced) return undefined;

        const top = state.book.top(PUBLISH_DEPTH);

        if (top.bids.length === 0 && top.asks.length === 0) {
            // Nothing to publish, but the last published prices are gone.
            postStalled([state.cmcId]);

            return undefined;
        }

        if (isCrossed(top)) {
            if (!state.snapshotCrossed) ctx.resync(state, "crossed book");

            return undefined;
        }

        return {
            cmcId: state.cmcId,
            bids: top.bids.map(toPair),
            asks: top.asks.map(toPair),
        };
    }

    function publishLatest(state: BookState): void {
        sender.offer(state.key, () => readUpdate(state));
    }

    const ctx: BookStreamContext = {
        get: (key) => Books.get(key),

        snapshot(state, bids, asks, meta) {
            state.book.replace(bids, asks);
            state.synced = true;
            state.rejected = false;
            state.attempts = 0;
            state.requestedAt = undefined;
            state.sequence = meta?.sequence;
            state.snapshotCrossed = isCrossed(state.book.top(1));
            resyncs.cancel(state.key);

            if (!state.announced) {
                state.announced = true;
                postSubscribed([state.cmcId]);
            }

            publishLatest(state);
        },

        delta(state, bids, asks, meta) {
            if (!state.synced) return;
            state.book.apply(bids, asks);

            if (meta?.sequence !== undefined) state.sequence = meta.sequence;
            publishLatest(state);
        },

        resync(state, reason) {
            if (Books.get(state.key) !== state) return;
            logger.warn(`resync ${state.key}: ${reason}`);
            dropBooks([state]);
            resyncs.add(state.key);
        },

        reject(key, message) {
            const state = Books.get(key);

            // A live book is never dropped on a stray error frame.
            if (!state || state.synced) {
                ctx.error(message);

                return;
            }

            state.rejected = true;
            state.requestedAt = undefined;
            resyncs.cancel(key);
            logger.error(`subscription rejected ${key}: ${message}`);
            postError(`${exchange} rejected ${key}: ${message}`, [state.cmcId]);
        },

        retry(key) {
            const state = Books.get(key);

            if (!state || state.synced || state.rejected) return;
            resyncs.add(key);
        },

        error(message) {
            logger.error(message);
            postError(`${exchange}: ${message}`);
        },
    };

    // --- reconcile commands -----------------------------------------------

    function subscribe(symbols: SymbolSubscription[]): void {
        const fresh: BookState[] = [];

        for (const item of symbols) {
            const key = adapter.keyForSymbol(item.symbol);
            const existing = Books.get(key);

            if (existing) {
                existing.cmcId = item.cmcId;
                continue;
            }

            const state: BookState = {
                key,
                cmcId: item.cmcId,
                book: new LocalOrderbook(adapter.maxDepth),
                synced: false,
                attempts: 0,
                rejected: false,
                announced: false,
                snapshotCrossed: false,
            };

            Books.set(key, state);
            fresh.push(state);
        }

        // Before the first connect the books just wait; `open` requests all.
        requestSubscribe(fresh);
    }

    function unsubscribe(symbols: SymbolSubscription[]): void {
        const keys: string[] = [];

        for (const item of symbols) {
            const key = adapter.keyForSymbol(item.symbol);
            const state = Books.get(key);

            if (!state) continue;
            // Free the book now; frames still in flight for this key are
            // dropped because `get()` no longer finds it.
            state.book.clear();
            Books.delete(key);
            sender.forget(key);
            resyncs.forget(key);

            if (!state.rejected) keys.push(key);
        }

        requestUnsubscribe(keys);
        postUnsubscribed(symbols.map((item) => item.cmcId));
    }

    // --- connection --------------------------------------------------------

    function stopTimers(): void {
        clearInterval(pingTimer);
        clearInterval(watchdogTimer);
        pingTimer = undefined;
        watchdogTimer = undefined;
        resyncs.reset();
        resetOutbound();
    }

    function watchdog(): void {
        const now = Date.now();

        if (now - lastMessageAt > adapter.idleTimeoutMs) {
            logger.warn(
                `no frame for ${adapter.idleTimeoutMs}ms, reconnecting`,
            );
            socket?.terminate();

            return;
        }

        for (const state of Books.values()) {
            if (state.synced || state.rejected) continue;

            if (state.requestedAt === undefined) continue;

            if (resyncs.has(state.key)) continue;

            if (now - state.requestedAt < SNAPSHOT_TIMEOUT_MS) continue;

            if (state.attempts >= MAX_SNAPSHOT_ATTEMPTS) {
                state.rejected = true;
                state.requestedAt = undefined;
                const message = `no snapshot for ${state.key} after ${state.attempts} attempts`;
                logger.error(message);
                postError(`${exchange}: ${message}`, [state.cmcId]);
                continue;
            }

            // Unsubscribe first: resubscribing a live topic does not always
            // re-send the snapshot.
            resyncs.add(state.key);
        }
    }

    function scheduleReconnect(): void {
        if (shuttingDown || reconnectTimer) return;

        const delay = Math.min(
            RECONNECT_BASE_DELAY_MS * 2 ** reconnectAttempt,
            RECONNECT_MAX_DELAY_MS,
        );

        reconnectAttempt += 1;
        logger.info(`reconnecting in ${delay}ms`);
        postState(threadId, exchange, WorkerState.Reconnecting);
        reconnectTimer = setTimeout(() => {
            reconnectTimer = undefined;
            connect();
        }, delay);
    }

    function connect(): void {
        if (shuttingDown) return;

        const ws = new WebSocket(adapter.url);
        socket = ws;

        ws.on("open", () => {
            if (socket !== ws) return;
            reconnectAttempt = 0;
            lastMessageAt = Date.now();
            logger.info(`socket open, subscribing ${Books.size} books`);
            postState(threadId, exchange, WorkerState.Connected);

            // Subscriptions die with the connection: replay every symbol and
            // give previously rejected ones another chance.
            for (const state of Books.values()) {
                resetBook(state);
                state.attempts = 0;
                state.rejected = false;
            }

            requestSubscribe([...Books.values()]);

            pingTimer = setInterval(
                () => enqueue(adapter.ping.frame),
                adapter.ping.intervalMs,
            );
            watchdogTimer = setInterval(watchdog, WATCHDOG_INTERVAL_MS);
        });

        ws.on("message", (raw: RawData) => {
            if (socket !== ws) return;
            lastMessageAt = Date.now();

            try {
                adapter.handleFrame(rawToText(raw), ctx);
            } catch (error) {
                // A bad frame must not crash the worker.
                logger.error(`failed to handle frame: ${describe(error)}`);
            }
        });

        ws.on("close", (code, reason) => {
            if (socket !== ws) return;
            stopTimers();

            // Every coin gets a new snapshot on the next connection.
            dropBooks([...Books.values()]);
            logger.info(
                `socket closed code=${code} reason=${reason.toString()}`,
            );
            postState(threadId, exchange, WorkerState.Closed);
            scheduleReconnect();
        });

        ws.on("error", (error) => {
            if (socket !== ws) return;
            logger.error(`socket error: ${describe(error)}`);
            postError(describe(error));
            ws.terminate();
        });
    }

    onCommand((command) => {
        if (command.type === "subscribe") subscribe(command.symbols);

        if (command.type === "unsubscribe") unsubscribe(command.symbols);

        if (command.type === "shutdown") {
            shuttingDown = true;
            stopTimers();
            sender.stop();
            clearTimeout(reconnectTimer);
            socket?.close();
            Books.clear();
            void publisher.close().finally(() => process.exit(0));
        }
    });

    subscribe(initialSymbols);
    connect();
}
