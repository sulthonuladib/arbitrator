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
    DEPTH_LEVELS,
    diffStream,
    isStreamTicker,
    parseDepthSnapshot,
    parseStreamData,
    type Snapshot,
    snapshotStream,
    streamTicker,
    TOKOCRYSTO_DEPTH_URL,
    TokocryptoDepthBodySchema,
    TOKOCRYSTO_LEGACY_WS_URL,
    TOKOCRYSTO_NEW_WS_URL,
    TOKOCRYSTO_QUOTE,
    type TokocryptoStreamEvent,
    TokocryptoStreamEventSchema,
} from "../tokocrypto";
import { TokocryptoFeed, type TokocryptoHost } from "../tokocrypto-feed";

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
    {
        name: "legacy",
        host: "snapshot",
        client: legacyClient,
        streamFor: snapshotStream,
    },
    {
        name: "new",
        host: "diff",
        client: newClient,
        streamFor: diffStream,
    },
] as const;

/** Every stream goes to the SDK's main spot connection (`/stream`). */
const WS_KEY = "main";

/** At most one book per coin is forwarded to RabbitMQ per interval. */
const SEND_INTERVAL_MS = 1000;

/** REST seed deadline; a hung request must not stall a coin. */
const SNAPSHOT_TIMEOUT_MS = 10_000;

/** Base ticker (`BTC`) -> cmcId, for subscribed symbols. */
const TickerStore = new Map<string, number>();

const errorMessage = (cause: unknown): string =>
    cause instanceof Error ? cause.message : JSON.stringify(cause);

/** The SDK attaches the combined-stream name to each event it emits. */
const SdkStreamEventSchema = Type.Object({ streamName: Type.String() });

/** SDK exception events wrap the underlying error in `error`. */
const SdkExceptionSchema = Type.Object({ error: Type.Unknown() });

const tickerOf = (symbol: string): string => streamTicker(diffStream(symbol));

/** GET one depth snapshot from Tokocrypto's REST API. */
async function fetchSnapshot(
    ticker: string,
    signal: AbortSignal,
): Promise<Snapshot> {
    const url = new URL(TOKOCRYSTO_DEPTH_URL);
    url.searchParams.set("symbol", `${ticker}_${TOKOCRYSTO_QUOTE}`);
    url.searchParams.set("limit", String(DEPTH_LEVELS));

    const timeout = AbortSignal.timeout(SNAPSHOT_TIMEOUT_MS);

    const response = await fetch(url, {
        signal: AbortSignal.any([timeout, signal]),
    });

    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const body = await response.json();

    if (!Value.Check(TokocryptoDepthBodySchema, body)) {
        throw new Error("unexpected depth response");
    }

    const snapshot = parseDepthSnapshot(body);

    if (!snapshot) throw new Error("unusable depth snapshot");

    return snapshot;
}

const feed = new TokocryptoFeed({
    fetchSnapshot,
    log: (message) => logger.warn(message),
});

function subscribe(symbols: SymbolSubscription[]): void {
    const tickers: string[] = [];
    const entries: Array<{ ticker: string; cmcId: number }> = [];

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
        entries.push({ ticker, cmcId: item.cmcId });
    }

    // Register before opening/subscribing sockets; seeding waits for a host
    // to connect (including a reconnect, which requeues missing books).
    feed.subscribe(entries);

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
        tickers.push(ticker);
    }

    feed.unsubscribe(tickers);

    if (tickers.length > 0) {
        for (const host of Hosts) {
            void host.client.unsubscribe(tickers.map(host.streamFor), WS_KEY);
        }
    }

    postUnsubscribed(symbols.map((item) => item.cmcId));
}

type SdkStreamEvent = Static<typeof SdkStreamEventSchema> &
    TokocryptoStreamEvent;

/** One SDK `message` event, already checked against the stream schemas. */
function handleMessage(event: SdkStreamEvent, host: TokocryptoHost): void {
    const frame = parseStreamData(event.streamName, event);
    const ticker = streamTicker(frame.stream);

    if (!TickerStore.has(ticker)) return;

    if (frame.type === "snapshot") {
        feed.handleSnapshot(ticker, frame.book, host);
    } else {
        feed.handleDiff(ticker, frame.diff, host);
    }
}

for (const { name, host, client } of Hosts) {
    client.on("open", () => {
        feed.setHostConnected(host, true);
        postState(threadId, exchange, WorkerState.Connected);
        logger.info(`${name} socket open`);
    });

    // The SDK emits stream data untyped: check it before it reaches a book.
    client.on("message", (event) => {
        if (!Value.Check(SdkStreamEventSchema, event)) return;

        if (!Value.Check(TokocryptoStreamEventSchema, event)) return;
        handleMessage(event, host);
    });

    client.on("reconnecting", () => {
        feed.setHostConnected(host, false);
        postState(threadId, exchange, WorkerState.Reconnecting);
        logger.info(`${name} socket closed, reconnecting`);
    });

    client.on("reconnected", () => {
        feed.setHostConnected(host, true);
        postState(threadId, exchange, WorkerState.Connected);
        logger.info(`${name} socket reconnected, resubscribing`);
    });

    client.on("close", () => {
        feed.setHostConnected(host, false);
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

const flushTimer = setInterval(() => {
    feed.flush((cmcId, book) => publisher.publish({ cmcId, ...book }));
}, SEND_INTERVAL_MS);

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
