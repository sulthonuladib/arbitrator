import { randomUUID } from "node:crypto";

import { type SymbolSubscription, WorkerState } from "@arbitrator/contracts";
import { createLogger } from "@arbitrator/logger";
import WebSocket, { type RawData } from "ws";

import { IdleWatch } from "../idle-watch";
import {
    type Book,
    decodeBook,
    decodeFrame,
    encodeRequests,
    MOBEE_WS_URL,
    orderBookTopic,
} from "../mobee";
import {
    bootstrap,
    createOrderbookPublisher,
    onCommand,
    postError,
    postStalled,
    postState,
    postSubscribed,
    postUnsubscribed,
} from "../protocol";

const { exchange, threadId, symbols: initialSymbols } = bootstrap();

const logger = createLogger(`arbitrator/sender/worker/${exchange}-${threadId}`);
const publisher = await createOrderbookPublisher(exchange);

const RECONNECT_DELAY_MS = 2000;

/** Mobee pushes every book about every 2 s. */
const IDLE_TIMEOUT_MS = 30_000;

const SEND_INTERVAL_MS = 1000;

type Method = "subscribe" | "unsubscribe";

/** `order_book.<TICKER>_IDR.current` -> cmcId. */
const Topics = new Map<string, number>();

/** Topics acked on the current connection. */
const Active = new Set<string>();

/** Topics with a request in flight on the current connection. */
const PendingTopics = new Set<string>();

/** Request id -> what it asked for, awaiting the `ack`. */
const PendingRequests = new Map<
    string,
    { method: Method; topics: Map<string, number> }
>();

/** Latest unpublished book per topic. */
const Dirty = new Map<string, Book>();

let socket: WebSocket | undefined;
let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
let shuttingDown = false;

const errorMessage = (cause: unknown): string =>
    cause instanceof Error ? cause.message : String(cause);

function request(method: Method, topics: Array<[string, number]>): void {
    if (topics.length === 0) return;

    if (socket?.readyState !== WebSocket.OPEN) return;

    const cmcIdByTopic = new Map(topics);

    for (const { id, topics: batch, frame } of encodeRequests(
        method,
        [...cmcIdByTopic.keys()],
        randomUUID,
    )) {
        PendingRequests.set(id, {
            method,
            topics: new Map(
                batch.map((topic) => [topic, cmcIdByTopic.get(topic)!]),
            ),
        });

        for (const topic of batch) PendingTopics.add(topic);
        socket.send(frame);
    }
}

function subscribe(symbols: SymbolSubscription[]): void {
    const entries: Array<[string, number]> = [];

    for (const item of symbols) {
        const topic = orderBookTopic(item.symbol);
        Topics.set(topic, item.cmcId);

        if (Active.has(topic) || PendingTopics.has(topic)) continue;
        entries.push([topic, item.cmcId]);
    }

    request("subscribe", entries);
}

function unsubscribe(symbols: SymbolSubscription[]): void {
    const entries: Array<[string, number]> = [];

    for (const item of symbols) {
        const topic = orderBookTopic(item.symbol);
        const cmcId = Topics.get(topic) ?? item.cmcId;

        if (!Topics.delete(topic)) continue;
        Dirty.delete(topic);

        if (Active.has(topic)) entries.push([topic, cmcId]);
    }

    request("unsubscribe", entries);
    postUnsubscribed(symbols.map((item) => item.cmcId));
}

function handleAck(
    id: string,
    rejected: Array<{ topic?: string; reason: string }>,
): void {
    const pending = PendingRequests.get(id);

    if (!pending) return;
    PendingRequests.delete(id);

    for (const topic of pending.topics.keys()) PendingTopics.delete(topic);

    const rejectedTopics = new Set<string>();

    for (const rejection of rejected) {
        // A rejection without a topic cannot be attributed; fail the request.
        const topics = rejection.topic
            ? [rejection.topic]
            : [...pending.topics.keys()];

        for (const topic of topics) rejectedTopics.add(topic);

        const cmcIds = topics
            .map((topic) => pending.topics.get(topic))
            .filter((cmcId): cmcId is number => cmcId !== undefined);

        logger.error(
            `mobee ${pending.method} rejected ${topics.join(", ")}: ${rejection.reason}`,
        );
        postError(
            `mobee ${pending.method} rejected for ${topics.join(", ")}: ${rejection.reason}`,
            cmcIds.length > 0 ? cmcIds : undefined,
        );

        if (pending.method === "subscribe") postStalled(cmcIds);
    }

    if (pending.method === "unsubscribe") {
        for (const topic of pending.topics.keys()) Active.delete(topic);

        return;
    }

    const subscribed: number[] = [];
    const stale: Array<[string, number]> = [];

    for (const [topic, cmcId] of pending.topics) {
        if (rejectedTopics.has(topic)) continue;
        Active.add(topic);

        // Unsubscribed while the subscribe was in flight.
        if (!Topics.has(topic)) stale.push([topic, cmcId]);
        else subscribed.push(cmcId);
    }

    if (subscribed.length > 0) postSubscribed(subscribed);
    request("unsubscribe", stale);
}

function handleMessage(raw: RawData): void {
    const buffer = Array.isArray(raw)
        ? Buffer.concat(raw)
        : raw instanceof ArrayBuffer
          ? new Uint8Array(raw)
          : raw;

    const frame = decodeFrame(buffer);

    if (!frame) return;

    if (frame.type === "ack") {
        handleAck(frame.id, frame.rejected);

        return;
    }

    if (frame.type !== "event" || !Topics.has(frame.topic)) return;

    const book = decodeBook(frame.payload);

    if (book) Dirty.set(frame.topic, book);
}

function flush(): void {
    for (const [topic, book] of Dirty) {
        const cmcId = Topics.get(topic);

        if (cmcId !== undefined) publisher.publish({ cmcId, ...book });
    }

    Dirty.clear();
}

function resetConnectionState(): void {
    Active.clear();
    PendingTopics.clear();
    PendingRequests.clear();
}

const idleWatch = new IdleWatch(IDLE_TIMEOUT_MS, () => {
    // Without subscriptions there is nothing to hear.
    if (Topics.size === 0) return;
    logger.warn(`no frame for ${IDLE_TIMEOUT_MS}ms, reconnecting`);
    // Unlike `close()`, this does not wait for an answer from the server.
    socket?.terminate();
});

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

    const ws = new WebSocket(MOBEE_WS_URL);
    socket = ws;
    idleWatch.start();

    ws.on("open", () => {
        if (socket !== ws) return;
        resetConnectionState();
        logger.info("socket open, subscribing");
        postState(threadId, exchange, WorkerState.Connected);
        // Subscriptions do not survive a reconnect: replay everything held.
        request("subscribe", [...Topics]);
    });

    ws.on("message", (raw: RawData) => {
        if (socket !== ws) return;
        idleWatch.touch();

        try {
            handleMessage(raw);
        } catch {
            // A bad frame must not crash the worker.
        }
    });

    ws.on("close", (code, reason) => {
        if (socket !== ws) return;
        idleWatch.stop();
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

onCommand((command) => {
    if (command.type === "subscribe") subscribe(command.symbols);

    if (command.type === "unsubscribe") unsubscribe(command.symbols);

    if (command.type === "shutdown") {
        shuttingDown = true;
        idleWatch.stop();
        clearInterval(flushTimer);
        clearTimeout(reconnectTimer);
        socket?.close();
        void publisher.close().finally(() => process.exit(0));
    }
});

subscribe(initialSymbols);

connect();
