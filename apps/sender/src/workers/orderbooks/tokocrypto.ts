import { type SymbolSubscription, WorkerState } from "@arbitrator/contracts";
import { createLogger } from "@arbitrator/logger";
import { WebsocketClient } from "binance";
import { type Static, Type } from "typebox";
import { Value } from "typebox/value";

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
    DEPTH_LEVELS,
    type DepthDiff,
    diffStream,
    isStreamTicker,
    parseDepthSnapshot,
    parseStreamData,
    TokocryptoDepthBodySchema,
    type TokocryptoStreamEvent,
    TokocryptoStreamEventSchema,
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

const silentLogger = { info: () => {}, trace: () => {}, error: () => {} };

/**
 * Tokocrypto splits its IDR books across two Binance-compatible hosts (see
 * `../tokocrypto`): the legacy one pushes partial-depth snapshots, the newer
 * one diffs. Neither serves the other's pairs and both silently accept an
 * unknown stream, so every symbol is subscribed on both and the frame shape
 * decides the book. The `binance` SDK drives both (subscribe, heartbeat,
 * reconnect + resubscribe); `wsUrl` points it at the host.
 */
const legacyClient = new WebsocketClient(
    { wsUrl: TOKOCRYSTO_LEGACY_WS_URL },
    silentLogger,
);

const newClient = new WebsocketClient(
    { wsUrl: TOKOCRYSTO_NEW_WS_URL },
    silentLogger,
);

const Hosts = [
    { name: "legacy", client: legacyClient, streamFor: snapshotStream },
    { name: "new", client: newClient, streamFor: diffStream },
] as const;

/** Every stream goes to the SDK's main spot connection (`/stream`). */
const WS_KEY = "main";

/** At most one book per coin is forwarded to RabbitMQ per interval. */
const SEND_INTERVAL_MS = 1000;

/** REST seed deadline; a hung request must not stall a coin forever. */
const SNAPSHOT_TIMEOUT_MS = 10_000;
const SNAPSHOT_RETRY_MS = 5000;

/** Diffs buffered while a REST snapshot is in flight, before starting over. */
const MAX_BUFFERED_DIFFS = 500;

/** Base ticker (`BTC`) -> cmcId. */
const TickerStore = new Map<string, number>();

/** ticker -> newest legacy snapshot not yet published. */
const Latest = new Map<string, Book>();

/** ticker -> local book chained from the diff host. */
const Books = new Map<string, DiffBook>();

/** Diff books changed since the last publish tick. */
const Dirty = new Set<string>();

type DiffBook = {
    book: TokocryptoBook;
    /** Diffs that arrived before the REST seed. */
    buffered: DepthDiff[];
    seeding: boolean;
};

const errorMessage = (cause: unknown): string =>
    cause instanceof Error ? cause.message : JSON.stringify(cause);

/** The SDK attaches the combined-stream name to each event it emits. */
const SdkStreamEventSchema = Type.Object({ streamName: Type.String() });

/** SDK exception events wrap the underlying error in `error`. */
const SdkExceptionSchema = Type.Object({ error: Type.Unknown() });

const tickerOf = (symbol: string): string => streamTicker(diffStream(symbol));

function subscribe(symbols: SymbolSubscription[]): void {
    const tickers: string[] = [];

    for (const item of symbols) {
        // A malformed stream makes the server close the socket (1008), taking
        // every other book on it down: refuse it before it is sent.
        if (!isStreamTicker(item.symbol)) {
            logger.error(`skipping ${item.symbol}: not a valid stream ticker`);
            postError(
                `tokocrypto cannot subscribe ${item.symbol}: not a valid stream ticker`,
                [item.cmcId],
            );
            continue;
        }

        const ticker = tickerOf(item.symbol);
        TickerStore.set(ticker, item.cmcId);
        tickers.push(ticker);
    }

    if (tickers.length > 0) {
        for (const host of Hosts) {
            void host.client.subscribe(tickers.map(host.streamFor), WS_KEY);
        }
    }

    if (symbols.length > 0) postSubscribed(symbols.map((item) => item.cmcId));
}

function unsubscribe(symbols: SymbolSubscription[]): void {
    const tickers: string[] = [];

    for (const item of symbols) {
        const ticker = tickerOf(item.symbol);

        if (!TickerStore.delete(ticker)) continue;
        Latest.delete(ticker);
        Books.delete(ticker);
        Dirty.delete(ticker);
        tickers.push(ticker);
    }

    if (tickers.length > 0) {
        for (const host of Hosts) {
            void host.client.unsubscribe(tickers.map(host.streamFor), WS_KEY);
        }
    }

    postUnsubscribed(symbols.map((item) => item.cmcId));
}

/** Seed a diff book from REST, then replay the diffs buffered meanwhile. */
async function seed(ticker: string, state: DiffBook): Promise<void> {
    state.seeding = true;

    try {
        const url = new URL(TOKOCRYSTO_DEPTH_URL);
        url.searchParams.set("symbol", `${ticker}_${TOKOCRYSTO_QUOTE}`);
        url.searchParams.set("limit", String(DEPTH_LEVELS));

        const response = await fetch(url, {
            signal: AbortSignal.timeout(SNAPSHOT_TIMEOUT_MS),
        });

        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const body = await response.json();

        if (!Value.Check(TokocryptoDepthBodySchema, body)) {
            throw new Error("unexpected depth response");
        }

        const snapshot = parseDepthSnapshot(body);

        if (!snapshot) throw new Error("unusable depth snapshot");

        // Unsubscribed (or reset by a reconnect) while the request was out.
        if (Books.get(ticker) !== state) return;

        state.book.seed(snapshot);

        for (const diff of state.buffered.splice(0)) {
            if (state.book.apply(diff) === "gap") {
                logger.info(`${ticker} buffered diffs do not chain, reseeding`);
                Books.delete(ticker);

                return;
            }
        }

        Dirty.add(ticker);
    } catch (error) {
        logger.error(
            `depth snapshot failed for ${ticker}: ${errorMessage(error)}`,
        );
        // The next diff after the delay starts a fresh seed.
        await new Promise((resolve) => setTimeout(resolve, SNAPSHOT_RETRY_MS));

        if (Books.get(ticker) === state) Books.delete(ticker);
    } finally {
        state.seeding = false;
    }
}

function handleDiff(ticker: string, diff: DepthDiff): void {
    let state = Books.get(ticker);

    if (!state) {
        state = { book: new TokocryptoBook(), buffered: [], seeding: false };
        Books.set(ticker, state);
    }

    if (!state.book.seeded) {
        state.buffered.push(diff);

        if (state.buffered.length > MAX_BUFFERED_DIFFS) Books.delete(ticker);
        else if (!state.seeding) void seed(ticker, state);

        return;
    }

    const result = state.book.apply(diff);

    if (result === "applied") Dirty.add(ticker);

    if (result === "gap") {
        // A `pu` break: drop the book, the next diff reseeds it from REST.
        logger.info(`${ticker} diff chain broke, reseeding`);
        Books.delete(ticker);
        Dirty.delete(ticker);
    }
}

type SdkStreamEvent = Static<typeof SdkStreamEventSchema> &
    TokocryptoStreamEvent;

/** One SDK `message` event, already checked against the stream schemas. */
function handleMessage(event: SdkStreamEvent): void {
    const frame = parseStreamData(event.streamName, event);
    const ticker = streamTicker(frame.stream);

    if (!TickerStore.has(ticker)) return;

    if (frame.type === "snapshot") Latest.set(ticker, frame.book);
    else handleDiff(ticker, frame.diff);
}

function flush(): void {
    for (const [ticker, book] of Latest) {
        const cmcId = TickerStore.get(ticker);

        if (cmcId !== undefined) publisher.publish({ cmcId, ...book });
    }

    Latest.clear();

    for (const ticker of Dirty) {
        const cmcId = TickerStore.get(ticker);
        const state = Books.get(ticker);

        if (cmcId === undefined || !state?.book.seeded || state.book.isEmpty) {
            continue;
        }

        publisher.publish({ cmcId, ...state.book.levels() });
    }

    Dirty.clear();
}

for (const { name, client } of Hosts) {
    client.on("open", () => {
        postState(threadId, exchange, WorkerState.Connected);
        logger.info(`${name} socket open`);
    });

    // The SDK emits stream data untyped: check it before it reaches a book.
    client.on("message", (event) => {
        if (!Value.Check(SdkStreamEventSchema, event)) return;

        if (!Value.Check(TokocryptoStreamEventSchema, event)) return;
        handleMessage(event);
    });

    client.on("reconnecting", () => {
        postState(threadId, exchange, WorkerState.Reconnecting);
        logger.info(`${name} socket closed, reconnecting`);

        // Diff books cannot chain across a reconnect: the next diff reseeds.
        if (client === newClient) {
            Books.clear();
            Dirty.clear();
        }
    });

    client.on("reconnected", () => {
        postState(threadId, exchange, WorkerState.Connected);
        logger.info(`${name} socket reconnected, resubscribing`);
    });

    client.on("close", () => {
        postState(threadId, exchange, WorkerState.Closed);
        logger.info(`${name} socket closed`);
    });

    client.on("exception", (error) => {
        const message = errorMessage(
            Value.Check(SdkExceptionSchema, error) ? error.error : error,
        );

        postError(`tokocrypto ${name}: ${message}`);
        logger.error(`${name} socket exception: ${message}`);
    });
}

const flushTimer = setInterval(flush, SEND_INTERVAL_MS);

onCommand((command) => {
    if (command.type === "subscribe") subscribe(command.symbols);

    if (command.type === "unsubscribe") unsubscribe(command.symbols);

    if (command.type === "shutdown") {
        clearInterval(flushTimer);

        for (const { client } of Hosts) client.closeAll();
        void publisher.close().finally(() => process.exit(0));
    }
});

subscribe(initialSymbols);
