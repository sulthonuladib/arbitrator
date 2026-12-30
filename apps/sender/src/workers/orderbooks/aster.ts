import {
    type JsonObject,
    type JsonValue,
    type SymbolSubscription,
    WorkerState,
} from "@arbitrator/contracts";
import { createLogger } from "@arbitrator/logger";
import WebSocket, { type RawData } from "ws";

import {
    ASTER_WS_URL,
    fetchAsterBook,
    parseAsterFrame,
    streamForSymbol,
} from "../aster";
import { IdleWatch } from "../idle-watch";
import { LatestSender } from "../latest-sender";
import {
    type BookSides,
    bootstrap,
    createOrderbookPublisher,
    onCommand,
    postError,
    postState,
    postSubscribed,
    postUnsubscribed,
} from "../protocol";
import { SilentBooks } from "../silent-books";

const { exchange, threadId, symbols: initialSymbols } = bootstrap();

const logger = createLogger(`arbitrator/sender/worker/${exchange}-${threadId}`);
const publisher = await createOrderbookPublisher(exchange);

const RECONNECT_DELAY_MS = 2000;

/** Two missed keepalive replies in a row mean a dead connection. */
const IDLE_TIMEOUT_MS = 45_000;
const KEEPALIVE_INTERVAL_MS = 20_000;

/** A depth request costs 2 of the 6000 weight Aster allows per minute. */
const REST_INTERVAL_MS = 250;

/** Aster stream (`btcusdt@depth20`) -> cmcId. */
const StreamStore = new Map<string, number>();

/** Subscribe request id -> its streams, awaiting the server's ack. */
const PendingSubscribes = new Map<number, string[]>();

const sender = new LatestSender(publisher);

/** Aster pushes only changes, and many of its coins are quiet for minutes. */
const silentBooks = new SilentBooks({
    fetchBook: fetchAsterBook,
    onBook: offerBook,
    requestIntervalMs: REST_INTERVAL_MS,
    log: (message) => logger.warn(message),
});

let socket: WebSocket | undefined;
let keepaliveTimer: ReturnType<typeof setInterval> | undefined;
let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
let requestId = 0;
let shuttingDown = false;

function offerBook(stream: string, book: BookSides): void {
    const cmcId = StreamStore.get(stream);

    if (cmcId === undefined) return;
    sender.offer(stream, () => ({ cmcId, ...book }));
}

/** Send a request and return its id; `undefined` while not connected. */
function request(method: string, extra: JsonObject = {}): number | undefined {
    if (socket?.readyState !== WebSocket.OPEN) return undefined;
    requestId += 1;
    socket.send(JSON.stringify({ method, ...extra, id: requestId }));

    return requestId;
}

/** One request for the whole batch; before the first connect it just waits. */
function subscribeStreams(streams: string[]): void {
    if (streams.length === 0) return;
    const id = request("SUBSCRIBE", { params: streams });

    if (id === undefined) return;
    PendingSubscribes.set(id, streams);
    silentBooks.watch(streams);
}

function subscribe(symbols: SymbolSubscription[]): void {
    const streams: string[] = [];

    for (const item of symbols) {
        const stream = streamForSymbol(item.symbol);
        StreamStore.set(stream, item.cmcId);
        streams.push(stream);
    }

    subscribeStreams(streams);
}

function unsubscribe(symbols: SymbolSubscription[]): void {
    const streams: string[] = [];

    for (const item of symbols) {
        const stream = streamForSymbol(item.symbol);

        if (!StreamStore.delete(stream)) continue;
        silentBooks.forget(stream);
        sender.forget(stream);
        streams.push(stream);
    }

    if (streams.length > 0) request("UNSUBSCRIBE", { params: streams });

    postUnsubscribed(symbols.map((item) => item.cmcId));
}

function handleAck(id: number): void {
    const streams = PendingSubscribes.get(id);

    if (!streams) return;
    PendingSubscribes.delete(id);
    postSubscribed(
        streams
            .map((stream) => StreamStore.get(stream))
            .filter((cmcId) => cmcId !== undefined),
    );
}

function handleMessage(raw: RawData): void {
    let json: JsonValue;

    try {
        json = JSON.parse(raw.toString());
    } catch {
        // A malformed frame must not take the worker down.
        return;
    }

    const frame = parseAsterFrame(json);

    if (!frame) return;

    if (frame.type === "book") {
        silentBooks.forget(frame.stream);
        offerBook(frame.stream, frame.book);

        return;
    }

    if (frame.type === "ack") {
        handleAck(frame.id);

        return;
    }

    logger.error(`request rejected: ${frame.message}`);
    postError(`aster request rejected: ${frame.message}`);
}

const idleWatch = new IdleWatch(IDLE_TIMEOUT_MS, () => {
    logger.warn(`no frame for ${IDLE_TIMEOUT_MS}ms, reconnecting`);
    // Unlike `close()`, this does not wait for an answer from the server.
    socket?.terminate();
});

function scheduleReconnect(): void {
    if (shuttingDown || reconnectTimer) return;
    postState(threadId, exchange, WorkerState.Reconnecting);
    reconnectTimer = setTimeout(() => {
        reconnectTimer = undefined;
        connect();
    }, RECONNECT_DELAY_MS);
}

function connect(): void {
    if (shuttingDown) return;

    // `ws` answers the server's pings by itself.
    const ws = new WebSocket(ASTER_WS_URL);
    socket = ws;
    idleWatch.start();

    ws.on("open", () => {
        if (socket !== ws) return;
        PendingSubscribes.clear();
        logger.info(`socket open, subscribing ${StreamStore.size} streams`);
        postState(threadId, exchange, WorkerState.Connected);
        subscribeStreams([...StreamStore.keys()]);

        // Always answered, so a connection of only quiet coins is not idle.
        clearInterval(keepaliveTimer);
        keepaliveTimer = setInterval(
            () => request("LIST_SUBSCRIPTIONS"),
            KEEPALIVE_INTERVAL_MS,
        );
    });

    ws.on("message", (raw) => {
        if (socket !== ws) return;
        idleWatch.touch();
        handleMessage(raw);
    });

    ws.on("close", (code, reason) => {
        if (socket !== ws) return;
        idleWatch.stop();
        clearInterval(keepaliveTimer);
        logger.info(`socket closed code=${code} reason=${reason.toString()}`);
        postState(threadId, exchange, WorkerState.Closed);
        scheduleReconnect();
    });

    ws.on("error", (error) => {
        if (socket !== ws) return;
        logger.error(`socket error: ${error.message}`);
        postError(error.message);
        ws.terminate();
    });
}

onCommand((command) => {
    if (command.type === "subscribe") subscribe(command.symbols);

    if (command.type === "unsubscribe") unsubscribe(command.symbols);

    if (command.type === "shutdown") {
        shuttingDown = true;
        idleWatch.stop();
        clearInterval(keepaliveTimer);
        clearTimeout(reconnectTimer);
        socket?.close();
        void publisher.close().finally(() => process.exit(0));
    }
});

subscribe(initialSymbols);

connect();
