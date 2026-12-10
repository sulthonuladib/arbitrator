import { type SymbolSubscription, WorkerState } from "@arbitrator/contracts";
import { createLogger } from "@arbitrator/logger";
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
    DEPTH_LEVELS,
    type DepthDiff,
    diffStream,
    encodeRequest,
    isStreamTicker,
    MAX_STREAMS_PER_REQUEST,
    parseDepthSnapshot,
    parseFrame,
    type RequestMethod,
    type Snapshot,
    snapshotStream,
    streamTicker,
    TOKOCRYSTO_DEPTH_URL,
    TOKOCRYSTO_LEGACY_WS_URL,
    TOKOCRYSTO_NEW_WS_URL,
    TOKOCRYSTO_QUOTE,
    TokocryptoBook,
} from "../tokocrypto";

const { exchange, threadId, symbols: initialSymbols } = bootstrap();

const logger = createLogger(`arbitrator/sender/worker/${exchange}-${threadId}`);
const publisher = await createOrderbookPublisher(exchange);

const RECONNECT_DELAY_MS = 2000;
/** At most one book per coin is forwarded to RabbitMQ per interval. */
const SEND_INTERVAL_MS = 1000;
/** REST seed deadline; a hung request must not stall a coin forever. */
const SNAPSHOT_TIMEOUT_MS = 10_000;
/** Diffs buffered while a REST snapshot is in flight, before forcing a reseed. */
const MAX_BUFFERED_DIFFS = 500;

/**
 * Tokocrypto splits its IDR books across two Binance-compatible hosts: legacy
 * pairs answer with partial-depth snapshots, newer ones with diff frames. Both
 * silently ignore a stream they do not serve, so every symbol is subscribed on
 * both and the frame shape decides how it is handled.
 */
type Link = {
    name: string;
    url: string;
    streamFor: (ticker: string) => string;
    socket: WebSocket | undefined;
    reconnectTimer: ReturnType<typeof setTimeout> | undefined;
    /** Streams acked on the current connection. */
    active: Set<string>;
    /** Streams with a subscribe/unsubscribe in flight. */
    pending: Set<string>;
    /** Request id -> what it asked for, awaiting the `{ result: null, id }`. */
    requests: Map<
        number,
        { method: RequestMethod; streams: Map<string, number> }
    >;
    requestId: number;
};

/** Local book state for a coin served by the diff host. */
type DiffState = {
    ticker: string;
    cmcId: number;
    book: TokocryptoBook;
    buffered: DepthDiff[];
    fetching: boolean;
    reseed: boolean;
    retryTimer: ReturnType<typeof setTimeout> | undefined;
    attempts: number;
};

const Links: Link[] = [
    {
        name: "legacy",
        url: TOKOCRYSTO_LEGACY_WS_URL,
        streamFor: snapshotStream,
        socket: undefined,
        reconnectTimer: undefined,
        active: new Set(),
        pending: new Set(),
        requests: new Map(),
        requestId: 0,
    },
    {
        name: "new",
        url: TOKOCRYSTO_NEW_WS_URL,
        streamFor: diffStream,
        socket: undefined,
        reconnectTimer: undefined,
        active: new Set(),
        pending: new Set(),
        requests: new Map(),
        requestId: 0,
    },
];

/** Base ticker -> cmcId, the single source for both links. */
const Symbols = new Map<string, number>();
/** Tickers already reported as subscribed (one post per coin, not per host). */
const Notified = new Set<string>();
/** Base ticker -> book maintained from the diff host. */
const Books = new Map<string, DiffState>();
/** Tickers whose diff book changed since the last publish tick. */
const Dirty = new Set<string>();

let shuttingDown = false;

const errorMessage = (error: unknown): string =>
    error instanceof Error ? error.message : String(error);

const tickerOf = (symbol: string): string => streamTicker(diffStream(symbol));

const anyLinkOpen = (): boolean =>
    Links.some((link) => link.socket?.readyState === WebSocket.OPEN);

function request(
    link: Link,
    method: RequestMethod,
    entries: ReadonlyArray<[stream: string, cmcId: number]>,
): void {
    if (entries.length === 0) return;
    if (link.socket?.readyState !== WebSocket.OPEN) return;

    for (
        let offset = 0;
        offset < entries.length;
        offset += MAX_STREAMS_PER_REQUEST
    ) {
        const batch = entries.slice(offset, offset + MAX_STREAMS_PER_REQUEST);
        link.requestId += 1;
        const id = link.requestId;
        link.requests.set(id, { method, streams: new Map(batch) });
        for (const [stream] of batch) link.pending.add(stream);
        link.socket.send(
            encodeRequest(
                id,
                method,
                batch.map(([stream]) => stream),
            ),
        );
    }
}

function subscribe(symbols: SymbolSubscription[]): void {
    const byLink = new Map<Link, Array<[string, number]>>(
        Links.map((link) => [link, []]),
    );

    for (const item of symbols) {
        if (!isStreamTicker(item.symbol)) {
            logger.error(`skipping ${item.symbol}: not a valid stream ticker`);
            postError(
                `tokocrypto cannot subscribe ${item.symbol}: not a valid stream ticker`,
                [item.cmcId],
            );
            continue;
        }

        const ticker = tickerOf(item.symbol);
        Symbols.set(ticker, item.cmcId);

        for (const link of Links) {
            const stream = link.streamFor(ticker);
            if (link.active.has(stream) || link.pending.has(stream)) continue;
            byLink.get(link)!.push([stream, item.cmcId]);
        }
    }

    for (const link of Links) request(link, "SUBSCRIBE", byLink.get(link)!);
}

function unsubscribe(symbols: SymbolSubscription[]): void {
    const byLink = new Map<Link, Array<[string, number]>>(
        Links.map((link) => [link, []]),
    );

    for (const item of symbols) {
        const ticker = tickerOf(item.symbol);
        const cmcId = Symbols.get(ticker) ?? item.cmcId;
        if (!Symbols.delete(ticker)) continue;
        Notified.delete(ticker);
        dropBook(ticker);

        for (const link of Links) {
            const stream = link.streamFor(ticker);
            if (link.active.has(stream))
                byLink.get(link)!.push([stream, cmcId]);
        }
    }

    for (const link of Links) request(link, "UNSUBSCRIBE", byLink.get(link)!);
    postUnsubscribed(symbols.map((item) => item.cmcId));
}

function dropBook(ticker: string): void {
    const state = Books.get(ticker);
    if (!state) return;
    clearTimeout(state.retryTimer);
    Books.delete(ticker);
    Dirty.delete(ticker);
}

function scheduleSnapshotRetry(state: DiffState): void {
    if (shuttingDown || state.retryTimer) return;
    state.attempts += 1;
    const delay = Math.min(2000 * state.attempts, 30_000);
    state.retryTimer = setTimeout(() => {
        state.retryTimer = undefined;
        void fetchSnapshot(state);
    }, delay);
}

/** Seed a diff book from REST and replay the diffs buffered meanwhile. */
async function fetchSnapshot(state: DiffState): Promise<void> {
    if (shuttingDown) return;
    if (state.fetching) {
        state.reseed = true;
        return;
    }
    state.fetching = true;

    try {
        const url = new URL(TOKOCRYSTO_DEPTH_URL);
        url.searchParams.set("symbol", `${state.ticker}_${TOKOCRYSTO_QUOTE}`);
        url.searchParams.set("limit", String(DEPTH_LEVELS));
        const response = await fetch(url, {
            signal: AbortSignal.timeout(SNAPSHOT_TIMEOUT_MS),
        });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const snapshot = parseDepthSnapshot(await response.json());
        if (!snapshot) throw new Error("unusable depth snapshot");
        seed(state, snapshot);
        state.attempts = 0;
        clearTimeout(state.retryTimer);
        state.retryTimer = undefined;
    } catch (error) {
        logger.error(
            `depth snapshot failed for ${state.ticker}: ${errorMessage(error)}`,
        );
        scheduleSnapshotRetry(state);
    } finally {
        state.fetching = false;
        if (state.reseed) {
            state.reseed = false;
            void fetchSnapshot(state);
        }
    }
}

function seed(state: DiffState, snapshot: Snapshot): void {
    state.book.seed(snapshot);
    const buffered = state.buffered.splice(0);
    for (const diff of buffered) {
        if (state.book.apply(diff) === "gap") {
            logger.info(
                `${state.ticker} buffered diff does not chain, reseeding`,
            );
            state.book.clear();
            state.buffered.length = 0;
            state.reseed = true;
            return;
        }
    }
    if (!state.book.isEmpty) Dirty.add(state.ticker);
}

function reseedDiff(state: DiffState, reason: string): void {
    logger.info(`${state.ticker} book out of sync (${reason}), reseeding`);
    state.book.clear();
    state.buffered.length = 0;
    Dirty.delete(state.ticker);
    void fetchSnapshot(state);
}

function handleDiff(ticker: string, cmcId: number, diff: DepthDiff): void {
    let state = Books.get(ticker);
    if (!state) {
        state = {
            ticker,
            cmcId,
            book: new TokocryptoBook(),
            buffered: [],
            fetching: false,
            reseed: false,
            retryTimer: undefined,
            attempts: 0,
        };
        Books.set(ticker, state);
    }

    if (!state.book.seeded) {
        state.buffered.push(diff);
        if (state.buffered.length > MAX_BUFFERED_DIFFS) {
            state.buffered.length = 0;
            state.reseed = true;
        }
        if (!state.fetching) void fetchSnapshot(state);
        return;
    }

    const result = state.book.apply(diff);
    if (result === "applied") Dirty.add(ticker);
    else if (result === "gap") reseedDiff(state, "pu chain break");
}

function handleFrame(link: Link, raw: RawData): void {
    const frame = parseFrame(raw.toString());
    if (!frame) return;

    if (frame.type === "snapshot") {
        const cmcId = Symbols.get(streamTicker(frame.stream));
        if (cmcId === undefined) return;
        publisher.publish({
            cmcId,
            asks: frame.book.asks,
            bids: frame.book.bids,
        });
        return;
    }

    if (frame.type === "diff") {
        const ticker = streamTicker(frame.stream);
        const cmcId = Symbols.get(ticker);
        if (cmcId === undefined) return;
        handleDiff(ticker, cmcId, frame.diff);
        return;
    }

    if (frame.type === "error") {
        const pending =
            frame.id === undefined ? undefined : link.requests.get(frame.id);
        if (frame.id !== undefined) {
            link.requests.delete(frame.id);
            for (const stream of pending?.streams.keys() ?? []) {
                link.pending.delete(stream);
            }
        }
        // The stream names make more sense in a log than the cmc ids alone.
        const names = pending ? [...pending.streams.keys()].join(", ") : "";
        logger.error(
            `tokocrypto ${link.name} request failed${names ? ` for ${names}` : ""}: ${frame.message}`,
        );
        postError(
            `tokocrypto ${link.name} request failed${names ? ` for ${names}` : ""}: ${frame.message}`,
            pending ? [...pending.streams.values()] : undefined,
        );
        return;
    }

    const pending = link.requests.get(frame.id);
    if (!pending) return;
    link.requests.delete(frame.id);
    for (const stream of pending.streams.keys()) link.pending.delete(stream);

    if (pending.method === "UNSUBSCRIBE") {
        for (const stream of pending.streams.keys()) link.active.delete(stream);
        return;
    }

    const subscribed: number[] = [];
    const stale: Array<[string, number]> = [];
    for (const [stream, cmcId] of pending.streams) {
        link.active.add(stream);
        const ticker = streamTicker(stream);
        // Unsubscribed while the subscribe was in flight.
        if (!Symbols.has(ticker)) stale.push([stream, cmcId]);
        else if (!Notified.has(ticker)) {
            Notified.add(ticker);
            subscribed.push(cmcId);
        }
    }
    if (subscribed.length > 0) postSubscribed(subscribed);
    if (stale.length > 0) request(link, "UNSUBSCRIBE", stale);
}

function flush(): void {
    for (const ticker of Dirty) {
        const state = Books.get(ticker);
        if (!state?.book.seeded || state.book.isEmpty) continue;
        publisher.publish({ cmcId: state.cmcId, ...state.book.levels() });
    }
    Dirty.clear();
}

function resetLinkState(link: Link): void {
    link.active.clear();
    link.pending.clear();
    link.requests.clear();
}

function scheduleReconnect(link: Link): void {
    if (shuttingDown || link.reconnectTimer) return;
    if (!anyLinkOpen()) postState(threadId, exchange, WorkerState.Reconnecting);
    link.reconnectTimer = setTimeout(() => {
        link.reconnectTimer = undefined;
        connect(link);
    }, RECONNECT_DELAY_MS);
}

function connect(link: Link): void {
    if (shuttingDown) return;

    const ws = new WebSocket(link.url);
    link.socket = ws;

    ws.on("open", () => {
        if (link.socket !== ws) return;
        resetLinkState(link);
        logger.info(
            `${link.name} socket open, subscribing ${Symbols.size} symbols`,
        );
        postState(threadId, exchange, WorkerState.Connected);
        // Subscriptions do not survive a reconnect: replay everything held.
        request(
            link,
            "SUBSCRIBE",
            [...Symbols].map(([ticker, cmcId]) => [
                link.streamFor(ticker),
                cmcId,
            ]),
        );
    });

    ws.on("message", (raw: RawData) => {
        if (link.socket !== ws) return;
        try {
            handleFrame(link, raw);
        } catch {
            // A bad frame must not crash the worker.
        }
    });

    ws.on("close", (code, reason) => {
        if (link.socket !== ws) return;
        resetLinkState(link);
        logger.info(
            `${link.name} socket closed code=${code} reason=${reason.toString()}`,
        );
        // Diff books cannot be chained across a reconnect: the next diff for a
        // coin reseeds it from REST.
        if (link.name === "new") {
            // Deleting during iteration is safe; the next diff reseeds.
            for (const ticker of Books.keys()) dropBook(ticker);
        }
        if (!anyLinkOpen()) postState(threadId, exchange, WorkerState.Closed);
        scheduleReconnect(link);
    });

    ws.on("error", (error) => {
        if (link.socket !== ws) return;
        logger.error(`${link.name} socket error: ${errorMessage(error)}`);
        postError(errorMessage(error));
        ws.close();
    });
}

const flushTimer = setInterval(flush, SEND_INTERVAL_MS);

onCommand((command) => {
    if (command.type === "subscribe") subscribe(command.symbols);
    if (command.type === "unsubscribe") unsubscribe(command.symbols);
    if (command.type === "shutdown") {
        shuttingDown = true;
        clearInterval(flushTimer);
        for (const link of Links) {
            clearTimeout(link.reconnectTimer);
            link.socket?.close();
        }
        for (const state of Books.values()) clearTimeout(state.retryTimer);
        void publisher.close().finally(() => process.exit(0));
    }
});

subscribe(initialSymbols);
for (const link of Links) connect(link);
