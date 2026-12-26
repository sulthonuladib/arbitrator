import { type SymbolSubscription, WorkerState } from "@arbitrator/contracts";
import { createLogger } from "@arbitrator/logger";
import WebSocket, { type RawData } from "ws";

import {
    decodeFrame,
    type HtxAckFrame,
    type HtxClientFrame,
    type HtxDelta,
    HtxFeed,
    type HtxSnapshot,
    HTX_FEED_URL,
    HTX_PUBLISH_DEPTH,
    parseFrame,
    pongFrame,
    snapshotRequestFrame,
    subscribeFrame,
    topicForSymbol,
    unsubscribeFrame,
} from "../htx";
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

/** HTX allows 50 valid requests/s per connection; pace below that. */
const SEND_INTERVAL_MS = 25;

/** At most one snapshot per coin is forwarded to RabbitMQ per interval. */
const PUBLISH_INTERVAL_MS = 1000;

/**
 * Subscribe first, then request the snapshot a moment later so buffered
 * deltas include the snapshot's `seqNum` as a `prevSeqNum` anchor.
 */
const SNAPSHOT_DELAY_MS = 250;
const SNAPSHOT_RETRY_MS = 1000;
const SNAPSHOT_REQUEST_TIMEOUT_MS = 10_000;

const IDLE_TIMEOUT_MS = 45_000;
const WATCHDOG_INTERVAL_MS = 5000;
const RECONNECT_BASE_DELAY_MS = 2000;
const RECONNECT_MAX_DELAY_MS = 30_000;

type PendingAction = "sub" | "unsub" | "req";

type PendingRequest = { action: PendingAction; topic: string };

type InFlightSnapshot = { id: string; at: number };

const feed = new HtxFeed();

/** request id -> what it asked for, awaiting an ack or error. */
const PendingRequests = new Map<string, PendingRequest>();

/** topic -> the snapshot request currently in flight. */
const SnapshotRequests = new Map<string, InFlightSnapshot>();

/** topic -> pending snapshot-request timer. */
const SnapshotTimers = new Map<string, ReturnType<typeof setTimeout>>();

/** Topics the exchange rejected (unknown symbol); not retried until restart. */
const Rejected = new Set<string>();

/** topic -> last publish time, for per-coin throttling. */
const LastSentAt = new Map<string, number>();

let socket: WebSocket | undefined;
let outbound: string[] = [];
let drainTimer: ReturnType<typeof setTimeout> | undefined;
let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
let requestSequence = 0;
let lastFrameAt = 0;
let reconnectAttempt = 0;
let shuttingDown = false;

const isOpen = (): boolean => socket?.readyState === WebSocket.OPEN;

const errorMessage = (cause: unknown): string =>
    cause instanceof Error ? cause.message : String(cause);

function toBytes(raw: RawData): Uint8Array {
    if (Buffer.isBuffer(raw)) return raw;

    if (raw instanceof ArrayBuffer) return new Uint8Array(raw);

    return new Uint8Array(Buffer.concat(raw));
}

// --- outbound, paced per connection ----------------------------------------

function drain(): void {
    if (drainTimer || !isOpen()) return;
    const frame = outbound.shift();

    if (frame === undefined) return;
    socket?.send(frame);
    drainTimer = setTimeout(() => {
        drainTimer = undefined;
        drain();
    }, SEND_INTERVAL_MS);
}

function enqueue(frame: HtxClientFrame): void {
    if (!isOpen()) return;
    outbound.push(JSON.stringify(frame));
    drain();
}

function resetOutbound(): void {
    outbound = [];
    clearTimeout(drainTimer);
    drainTimer = undefined;
}

// --- subscriptions and snapshots --------------------------------------------

function sendRequest(action: PendingAction, topic: string): void {
    if (!isOpen()) return;

    const id = `htx-${++requestSequence}`;
    PendingRequests.set(id, { action, topic });

    if (action === "req") {
        SnapshotRequests.set(topic, { id, at: Date.now() });
    }

    const frame =
        action === "sub"
            ? subscribeFrame(topic, id)
            : action === "unsub"
              ? unsubscribeFrame(topic, id)
              : snapshotRequestFrame(topic, id);

    enqueue(frame);
}

function clearSnapshotTimer(topic: string): void {
    const timer = SnapshotTimers.get(topic);

    if (timer === undefined) return;
    clearTimeout(timer);
    SnapshotTimers.delete(topic);
}

function clearSnapshotTimers(): void {
    for (const timer of SnapshotTimers.values()) clearTimeout(timer);
    SnapshotTimers.clear();
}

function scheduleSnapshot(
    topic: string,
    delayMs: number = SNAPSHOT_DELAY_MS,
): void {
    if (!isOpen() || !feed.has(topic) || Rejected.has(topic)) return;

    if (SnapshotTimers.has(topic)) return;

    const timer = setTimeout(() => {
        SnapshotTimers.delete(topic);

        if (!isOpen() || !feed.has(topic) || Rejected.has(topic)) return;

        if (feed.isSynced(topic) || SnapshotRequests.has(topic)) return;
        sendRequest("req", topic);
    }, delayMs);

    SnapshotTimers.set(topic, timer);
}

function subscribe(symbols: SymbolSubscription[]): void {
    for (const item of symbols) {
        const topic = topicForSymbol(item.symbol);

        if (!feed.subscribe(topic, item.cmcId)) continue;
        Rejected.delete(topic);

        // Before the first connect the topic just waits; `onOpen` sends it.
        if (isOpen()) sendRequest("sub", topic);
    }
}

function unsubscribe(symbols: SymbolSubscription[]): void {
    for (const item of symbols) {
        const topic = topicForSymbol(item.symbol);

        if (!feed.unsubscribe(topic)) continue;

        clearSnapshotTimer(topic);
        LastSentAt.delete(topic);

        const inFlight = SnapshotRequests.get(topic);

        if (inFlight) {
            PendingRequests.delete(inFlight.id);
            SnapshotRequests.delete(topic);
        }

        // A rejected topic never made it onto the exchange's active list.
        if (!Rejected.delete(topic) && isOpen()) {
            sendRequest("unsub", topic);
        }
    }

    postUnsubscribed(symbols.map((item) => item.cmcId));
}

// --- frame handling ---------------------------------------------------------

function maybePublish(topic: string): void {
    const cmcId = feed.cmcId(topic);

    if (cmcId === undefined) return;
    const now = Date.now();
    const lastSentAt = LastSentAt.get(topic);

    if (lastSentAt !== undefined && now - lastSentAt < PUBLISH_INTERVAL_MS) {
        return;
    }

    const top = feed.top(topic, HTX_PUBLISH_DEPTH);

    if (!top) return;
    LastSentAt.set(topic, now);
    publisher.publish({ cmcId, asks: top.asks, bids: top.bids });
}

function handleSnapshotResponse(topic: string, snapshot: HtxSnapshot): void {
    const outcome = feed.handleSnapshot(topic, snapshot);

    if (outcome.type === "applied") {
        maybePublish(topic);

        return;
    }

    if (outcome.type === "resync") {
        logger.warn(`resync ${topic}: ${outcome.reason}`);
        scheduleSnapshot(topic);
    }
}

function handleAck(frame: HtxAckFrame): void {
    const pending = PendingRequests.get(frame.id);

    if (!pending) return;
    PendingRequests.delete(frame.id);

    const topic = pending.topic;

    if (pending.action === "req") {
        const inFlight = SnapshotRequests.get(topic);

        if (inFlight?.id === frame.id) SnapshotRequests.delete(topic);
    }

    if (pending.action === "sub") {
        const cmcId = feed.cmcId(topic);

        if (cmcId !== undefined) postSubscribed([cmcId]);
        scheduleSnapshot(topic);

        return;
    }

    if (pending.action === "unsub") return;

    if (frame.snapshot) {
        handleSnapshotResponse(topic, frame.snapshot);

        return;
    }

    scheduleSnapshot(topic, SNAPSHOT_RETRY_MS);
}

function handleError(
    id: string | undefined,
    code: string,
    message: string,
): void {
    const pending = id === undefined ? undefined : PendingRequests.get(id);

    if (id !== undefined) PendingRequests.delete(id);

    if (pending?.action === "req") {
        const inFlight = SnapshotRequests.get(pending.topic);

        if (inFlight?.id === id) SnapshotRequests.delete(pending.topic);
    }

    const label = pending ? `${pending.action} ${pending.topic}` : "request";
    const detail = `${code} ${message}`.trim() || "request failed";
    const cmcId = pending ? feed.cmcId(pending.topic) : undefined;

    logger.error(`htx ${label} failed: ${detail}`);
    postError(
        `htx ${label} rejected: ${detail}`,
        cmcId === undefined ? undefined : [cmcId],
    );

    if (pending?.action === "sub") {
        Rejected.add(pending.topic);
        clearSnapshotTimer(pending.topic);

        return;
    }

    if (pending?.action === "req") {
        scheduleSnapshot(pending.topic, SNAPSHOT_RETRY_MS);
    }
}

function handleDelta(topic: string, delta: HtxDelta): void {
    if (Rejected.has(topic)) return;
    const outcome = feed.handleDelta(topic, delta);

    if (outcome.type === "applied") {
        maybePublish(topic);

        return;
    }

    if (outcome.type === "resync") {
        logger.warn(`resync ${topic}: ${outcome.reason}`);
        scheduleSnapshot(topic);
    }
}

function handleMessage(raw: RawData): void {
    lastFrameAt = Date.now();

    let text: string;

    try {
        text = decodeFrame(toBytes(raw));
    } catch (error) {
        logger.error(`failed to decode frame: ${errorMessage(error)}`);

        return;
    }

    const frame = parseFrame(text);

    if (!frame || frame.type === "other") return;

    if (frame.type === "ping") {
        // The server closes a connection whose pong does not echo its timestamp.
        if (isOpen()) socket?.send(JSON.stringify(pongFrame(frame.ts)));

        return;
    }

    if (frame.type === "pong") return;

    if (frame.type === "ack") {
        handleAck(frame);

        return;
    }

    if (frame.type === "error") {
        handleError(frame.id, frame.code, frame.message);

        return;
    }

    handleDelta(frame.topic, frame.delta);
}

// --- connection -------------------------------------------------------------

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

function resetConnectionState(): void {
    clearSnapshotTimers();
    SnapshotRequests.clear();
    PendingRequests.clear();
    LastSentAt.clear();
    resetOutbound();
    feed.clearBooks();
}

function onOpen(ws: WebSocket): void {
    if (socket !== ws) return;
    reconnectAttempt = 0;
    lastFrameAt = Date.now();
    resetConnectionState();
    postState(threadId, exchange, WorkerState.Connected);

    const topics = feed.listTopics().filter((topic) => !Rejected.has(topic));

    logger.info(`socket open, subscribing ${topics.length} topics`);

    for (const topic of topics) sendRequest("sub", topic);
}

function onClose(ws: WebSocket, code: number, reason: Buffer): void {
    if (socket !== ws) return;
    resetConnectionState();
    logger.info(`socket closed code=${code} reason=${reason.toString()}`);
    postState(threadId, exchange, WorkerState.Closed);
    scheduleReconnect();
}

function connect(): void {
    if (shuttingDown) return;

    const ws = new WebSocket(HTX_FEED_URL);
    socket = ws;

    ws.on("open", () => onOpen(ws));

    ws.on("message", (raw) => {
        if (socket !== ws) return;
        handleMessage(raw);
    });

    ws.on("close", (code, reason) => onClose(ws, code, reason));

    ws.on("error", (error) => {
        if (socket !== ws) return;
        const message = errorMessage(error);

        logger.error(`socket error: ${message}`);
        postError(message);
        ws.terminate();
    });
}

function watchdog(): void {
    if (!isOpen()) return;
    const now = Date.now();

    if (now - lastFrameAt > IDLE_TIMEOUT_MS) {
        logger.warn(`no frame for ${IDLE_TIMEOUT_MS}ms, reconnecting`);
        socket?.terminate();

        return;
    }

    for (const topic of feed.listTopics()) {
        if (Rejected.has(topic) || feed.isSynced(topic)) continue;

        const inFlight = SnapshotRequests.get(topic);

        if (inFlight) {
            if (now - inFlight.at <= SNAPSHOT_REQUEST_TIMEOUT_MS) continue;

            PendingRequests.delete(inFlight.id);
            SnapshotRequests.delete(topic);
        }

        if (SnapshotTimers.has(topic)) continue;
        scheduleSnapshot(topic);
    }
}

const watchdogTimer = setInterval(watchdog, WATCHDOG_INTERVAL_MS);

onCommand((command) => {
    if (command.type === "subscribe") subscribe(command.symbols);

    if (command.type === "unsubscribe") unsubscribe(command.symbols);

    if (command.type === "shutdown") {
        shuttingDown = true;
        clearInterval(watchdogTimer);
        clearTimeout(reconnectTimer);
        resetConnectionState();
        socket?.close();
        feed.clearBooks();
        void publisher.close().finally(() => process.exit(0));
    }
});

subscribe(initialSymbols);

connect();
