import { randomUUID } from "node:crypto";

import { type SymbolSubscription, WorkerState } from "@arbitrator/contracts";
import { createLogger } from "@arbitrator/logger";
import WebSocket, { type RawData } from "ws";

import {
    DEPTH_LEVELS,
    LBANK_WS_URL,
    MAX_PAIRS_PER_FRAME,
    pairForSymbol,
    parseFrame,
    pingFrame,
    pongFrame,
    subscribeFrame,
    unsubscribeFrame,
} from "../lbank";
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

/** One outbound subscribe/unsubscribe frame per interval (the front end paces too). */
const OUTBOUND_INTERVAL_MS = 50;
/** At most one snapshot per coin is forwarded to RabbitMQ per interval. */
const SEND_INTERVAL_MS = 1000;
/** The server pings every 30 s and expects a pong; we ping it every 20 s. */
const PING_INTERVAL_MS = 20_000;
/** No ack for a pair after this long -> re-send its subscribe (the frame may have been dropped). */
const RESUBSCRIBE_AFTER_MS = 15_000;
const MAX_RESUBSCRIBE_ATTEMPTS = 3;
const WATCHDOG_INTERVAL_MS = 5_000;
const RECONNECT_DELAY_MS = 2_000;

/** pair (`BTC_USDT`) -> cmcId. */
const PairStore = new Map<string, number>();
/** pair -> last time a snapshot was published, for per-coin throttling. */
const LastSentAt = new Map<string, number>();
/** pair -> ack received on the current connection (a subscribe is only announced then). */
const AckedPairs = new Set<string>();
/** pair -> when its subscribe last went out on the current connection. */
const SubscribeSentAt = new Map<string, number>();
/** pair -> re-subscribes sent since the last ack (watchdog). */
const Attempts = new Map<string, number>();
/** Pairs the server rejected; not retried until reconnect. */
const RejectedPairs = new Map<string, string>();
/** Pairs waiting to go out on the current connection. */
const PendingSubscribe = new Set<string>();
const PendingUnsubscribe = new Set<string>();

let socket: WebSocket | undefined;
let outboundTimer: ReturnType<typeof setTimeout> | undefined;
let pingTimer: ReturnType<typeof setInterval> | undefined;
let watchdogTimer: ReturnType<typeof setInterval> | undefined;
let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
let shuttingDown = false;

const isOpen = (): boolean => socket?.readyState === WebSocket.OPEN;

/** Heartbeats bypass the paced queue: they are urgent and never rate-limited. */
function sendNow(payload: string): void {
    if (!isOpen()) return;
    try {
        socket?.send(payload);
    } catch (error) {
        // The socket can close between the state check and the send.
        logger.error(
            `send failed: ${error instanceof Error ? error.message : String(error)}`,
        );
    }
}

function scheduleOutbound(): void {
    if (outboundTimer !== undefined || !isOpen()) return;
    outboundTimer = setTimeout(() => {
        outboundTimer = undefined;
        flushOutbound();
    }, OUTBOUND_INTERVAL_MS);
}

/** Send at most one frame: up to 10 pairs per topic frame. */
function flushOutbound(): void {
    if (!isOpen()) return;

    const tid = randomUUID();

    if (PendingUnsubscribe.size > 0) {
        const pairs = [...PendingUnsubscribe].slice(0, MAX_PAIRS_PER_FRAME);
        for (const pair of pairs) {
            PendingUnsubscribe.delete(pair);
            AckedPairs.delete(pair);
            SubscribeSentAt.delete(pair);
            Attempts.delete(pair);
        }
        sendNow(unsubscribeFrame(pairs, tid));
        scheduleOutbound();
        return;
    }

    const pairs = [...PendingSubscribe].slice(0, MAX_PAIRS_PER_FRAME);
    if (pairs.length === 0) return;

    for (const pair of pairs) {
        PendingSubscribe.delete(pair);
        SubscribeSentAt.set(pair, Date.now());
    }
    sendNow(subscribeFrame(pairs, tid));
    scheduleOutbound();
}

function resetConnectionState(): void {
    AckedPairs.clear();
    SubscribeSentAt.clear();
    Attempts.clear();
    RejectedPairs.clear();
    PendingSubscribe.clear();
    PendingUnsubscribe.clear();
    if (outboundTimer !== undefined) {
        clearTimeout(outboundTimer);
        outboundTimer = undefined;
    }
}

function subscribe(symbols: SymbolSubscription[]): void {
    for (const item of symbols) {
        const pair = pairForSymbol(item.symbol);
        PairStore.set(pair, item.cmcId);
        if (AckedPairs.has(pair) || RejectedPairs.has(pair)) continue;
        PendingUnsubscribe.delete(pair);
        if (PendingSubscribe.has(pair)) continue;
        PendingSubscribe.add(pair);
    }
    scheduleOutbound();
}

function unsubscribe(symbols: SymbolSubscription[]): void {
    const removed: number[] = [];
    for (const item of symbols) {
        const pair = pairForSymbol(item.symbol);
        if (PairStore.delete(pair)) removed.push(item.cmcId);
        LastSentAt.delete(pair);
        PendingSubscribe.delete(pair);
        // Only pairs the server actually acked need an unsub frame.
        if (AckedPairs.has(pair)) PendingUnsubscribe.add(pair);
        AckedPairs.delete(pair);
        SubscribeSentAt.delete(pair);
        Attempts.delete(pair);
    }
    scheduleOutbound();
    if (removed.length > 0) postUnsubscribed(removed);
}

function handleAck(
    action: "sub" | "unsub",
    pair: string,
    code: number,
    message: string,
): void {
    const cmcId = PairStore.get(pair) ?? PairStore.get(pair.toUpperCase());

    if (action === "unsub") return;

    if (code !== 200) {
        RejectedPairs.set(pair, `${code} ${message}`.trim());
        Attempts.delete(pair);
        logger.error(`lbank rejected ${pair}: ${code} ${message}`);
        postError(
            `lbank subscribe rejected for ${pair}: ${code} ${message}`.trim(),
            cmcId === undefined ? undefined : [cmcId],
        );
        return;
    }

    AckedPairs.add(pair);
    Attempts.delete(pair);
    // The pair was unsubscribed while the ack was in flight.
    if (!PairStore.has(pair)) {
        PendingUnsubscribe.add(pair);
        scheduleOutbound();
        return;
    }
    if (cmcId !== undefined) postSubscribed([cmcId]);
}

function handleDepth(
    pair: string,
    asks: [number, number][],
    bids: [number, number][],
): void {
    const cmcId = PairStore.get(pair) ?? PairStore.get(pair.toUpperCase());
    if (cmcId === undefined) return;

    // Throttle the broker per coin; LBank pushes several times a second, and
    // the receiver only needs the latest snapshot each second.
    const now = Date.now();
    const lastSentAt = LastSentAt.get(pair);
    if (lastSentAt !== undefined && now - lastSentAt < SEND_INTERVAL_MS) return;
    LastSentAt.set(pair, now);

    publisher.publish({ cmcId, asks, bids });
}

/** Re-send subscribes for pairs the server never acked. */
function runWatchdog(): void {
    const now = Date.now();
    for (const pair of PairStore.keys()) {
        if (AckedPairs.has(pair) || RejectedPairs.has(pair)) continue;
        if (PendingSubscribe.has(pair) || PendingUnsubscribe.has(pair))
            continue;

        const sentAt = SubscribeSentAt.get(pair);
        if (sentAt === undefined || now - sentAt < RESUBSCRIBE_AFTER_MS)
            continue;

        const attempts = Attempts.get(pair) ?? 0;
        if (attempts >= MAX_RESUBSCRIBE_ATTEMPTS) {
            // Give up until the next reconnect instead of hammering the socket.
            RejectedPairs.set(pair, "no ack after 3 attempts");
            const cmcId = PairStore.get(pair);
            logger.error(`lbank never acked ${pair}`);
            postError(
                `lbank never acknowledged ${pair} after ${attempts} attempts`,
                cmcId === undefined ? undefined : [cmcId],
            );
            continue;
        }

        Attempts.set(pair, attempts + 1);
        PendingSubscribe.add(pair);
    }
    scheduleOutbound();
}

/** The server answers a bad frame with a bare `{}`; re-send everything unacked. */
function requeueUnacked(): number {
    let requeued = 0;
    for (const pair of PairStore.keys()) {
        if (AckedPairs.has(pair) || RejectedPairs.has(pair)) continue;
        if (PendingSubscribe.has(pair) || PendingUnsubscribe.has(pair))
            continue;
        const attempts = Attempts.get(pair) ?? 0;
        if (attempts >= MAX_RESUBSCRIBE_ATTEMPTS) continue;
        Attempts.set(pair, attempts + 1);
        PendingSubscribe.add(pair);
        requeued += 1;
    }
    scheduleOutbound();
    return requeued;
}

function toText(raw: RawData): string {
    if (typeof raw === "string") return raw;
    if (Buffer.isBuffer(raw)) return raw.toString("utf8");
    if (raw instanceof ArrayBuffer) return Buffer.from(raw).toString("utf8");
    return Buffer.concat(raw).toString("utf8");
}

function handleFrame(raw: RawData): void {
    const frame = parseFrame(toText(raw));
    if (!frame) return;

    if (frame.type === "depth") {
        handleDepth(frame.pair, frame.asks, frame.bids);
        return;
    }
    if (frame.type === "ack") {
        handleAck(frame.action, frame.pair, frame.code, frame.message);
        return;
    }
    if (frame.type === "ping") {
        sendNow(pongFrame(frame.ts));
        return;
    }
    if (frame.type === "invalid") {
        const requeued = requeueUnacked();
        logger.error(
            `lbank dropped a subscribe frame (bare {} response), re-queued ${requeued} pairs`,
        );
        postError(
            `lbank dropped a subscribe frame (${requeued} pairs re-queued)`,
        );
    }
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

    const ws = new WebSocket(LBANK_WS_URL);
    socket = ws;

    ws.on("open", () => {
        if (socket !== ws) return;
        resetConnectionState();
        logger.info(`socket open, subscribing ${PairStore.size} pairs`);
        postState(threadId, exchange, WorkerState.Connected);

        // A reconnect drops every subscription, so replay everything held.
        for (const pair of PairStore.keys()) PendingSubscribe.add(pair);
        flushOutbound();

        clearInterval(pingTimer);
        pingTimer = setInterval(() => {
            sendNow(pingFrame(Date.now()));
        }, PING_INTERVAL_MS);

        clearInterval(watchdogTimer);
        watchdogTimer = setInterval(runWatchdog, WATCHDOG_INTERVAL_MS);
    });

    ws.on("message", (raw) => {
        if (socket !== ws) return;
        handleFrame(raw);
    });

    ws.on("close", (code, reason) => {
        if (socket !== ws) return;
        clearInterval(pingTimer);
        clearInterval(watchdogTimer);
        pingTimer = undefined;
        watchdogTimer = undefined;
        resetConnectionState();
        logger.info(`socket closed code=${code} reason=${reason.toString()}`);
        postState(threadId, exchange, WorkerState.Closed);
        scheduleReconnect();
    });

    ws.on("error", (error) => {
        if (socket !== ws) return;
        logger.error(
            `socket error: ${error instanceof Error ? error.message : String(error)}`,
        );
        postError(error instanceof Error ? error.message : String(error));
        ws.close();
    });
}

onCommand((command) => {
    if (command.type === "subscribe") subscribe(command.symbols);
    if (command.type === "unsubscribe") unsubscribe(command.symbols);
    if (command.type === "shutdown") {
        shuttingDown = true;
        clearTimeout(reconnectTimer);
        clearTimeout(outboundTimer);
        clearInterval(pingTimer);
        clearInterval(watchdogTimer);
        socket?.close();
        void publisher.close().finally(() => process.exit(0));
    }
});

logger.info(
    `lbank v3 depth ${DEPTH_LEVELS} levels, ${MAX_PAIRS_PER_FRAME} pairs/frame`,
);
subscribe(initialSymbols);
connect();
