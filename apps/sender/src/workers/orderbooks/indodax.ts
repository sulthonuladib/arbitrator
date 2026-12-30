// import { threadId as nodeThreadId } from "node:worker_threads";

import {
    type JsonObject,
    type JsonValue,
    type SymbolSubscription,
    WorkerState,
} from "@arbitrator/contracts";
import { createLogger } from "@arbitrator/logger";
import { Type } from "typebox";
import { Value } from "typebox/value";
import WebSocket, { type RawData } from "ws";

import { IdleWatch } from "../idle-watch";
import { channelForPair, fetchIndodaxBook, parseBookPush } from "../indodax";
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
import { INDODAX_SUBSCRIBE_PAIR_ID_BY_CMC_ID } from "./indodax-symbols";

const { exchange, threadId, symbols: initialSymbols } = bootstrap();

const logger = createLogger(`arbitrator/sender/worker/${exchange}-${threadId}`);
const publisher = await createOrderbookPublisher(exchange);

const WS_URL = "wss://ws3.indodax.com/ws/";

// Static token published by Indodax in the market data docs.
const TOKEN =
    "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJleHAiOjE5NDY2MTg0MTV9.UR1lBM6Eqh0yWz-PVirw1uPCxe60FdchR8eNVdsskeo";

const RECONNECT_DELAY_MS = 2000;

/** Two missed ping replies in a row mean a dead connection. */
const IDLE_TIMEOUT_MS = 45_000;
const PING_INTERVAL_MS = 20_000;

/**
 * Indodax allows 180 REST requests a minute per IP, and every Indodax worker
 * runs its own queue: 15 a minute each leaves room for 12 workers.
 */
const REST_INTERVAL_MS = 4000;

/** The auth ack, a subscribe ack and a ping reply all carry the request `id`. */
const IdFrameSchema = Type.Object({ id: Type.Number() });

/** indodax channel (e.g. `market:order-book-btcidr`) -> cmcId. */
const ChannelStore = new Map<string, number>();

const sender = new LatestSender(publisher);

/** A quiet coin may not push for minutes, so it starts over REST. */
const silentBooks = new SilentBooks({
    fetchBook: fetchIndodaxBook,
    onBook: offerBook,
    requestIntervalMs: REST_INTERVAL_MS,
    log: (message) => logger.warn(message),
});

/** Channels subscribed on the current connection; reset on every (re)connect. */
const SentChannels = new Set<string>();

/** Subscribe request id -> channel, awaiting the server's ack. */
const PendingSubscribes = new Map<number, string>();

let socket: WebSocket | undefined;
let pingTimer: ReturnType<typeof setInterval> | undefined;
let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
let authenticated = false;
let authRequestId = 0;
let requestId = 0;
let shuttingDown = false;

const nextRequestId = () => {
    requestId += 1;

    return requestId;
};

const channelForSymbol = (cmcId: number, symbol: string): string => {
    const pairId =
        INDODAX_SUBSCRIBE_PAIR_ID_BY_CMC_ID.get(cmcId) ?? defaultPairId(symbol);

    return channelForPair(pairId);
};

const defaultPairId = (symbol: string): string => {
    const base = symbol.toLowerCase();

    return base.endsWith("idr") ? base : `${base}idr`;
};

function offerBook(channel: string, book: BookSides): void {
    const cmcId = ChannelStore.get(channel);

    if (cmcId === undefined) return;
    sender.offer(channel, () => ({ cmcId, ...book }));
}

function parseFrames(raw: RawData): JsonValue[] {
    try {
        const frames: JsonValue[] = [];

        for (const line of raw.toString().split("\n")) {
            const trimmed = line.trim();

            if (trimmed.length === 0) continue;

            try {
                frames.push(JSON.parse(trimmed));
            } catch {
                // Ignore a malformed line; keep any valid frames from the same read.
            }
        }

        return frames;
    } catch {
        // Never let a malformed frame take the worker down.
        return [];
    }
}

function send(payload: JsonObject): void {
    if (socket?.readyState === WebSocket.OPEN) {
        socket.send(JSON.stringify(payload));
    }
}

function subscribeChannel(channel: string): void {
    if (!authenticated || SentChannels.has(channel)) return;
    SentChannels.add(channel);
    const id = nextRequestId();
    PendingSubscribes.set(id, channel);
    send({ method: 1, params: { channel }, id });
    silentBooks.watch([channel]);
}

function unsubscribeChannel(channel: string): void {
    if (!SentChannels.delete(channel)) return;
    send({ method: 2, params: { channel }, id: nextRequestId() });
}

function subscribe(symbols: SymbolSubscription[]): void {
    for (const item of symbols) {
        const channel = channelForSymbol(item.cmcId, item.symbol);
        ChannelStore.set(channel, item.cmcId);
        subscribeChannel(channel);
    }
}

function unsubscribe(symbols: SymbolSubscription[]): void {
    for (const item of symbols) {
        const channel = channelForSymbol(item.cmcId, item.symbol);

        if (!ChannelStore.delete(channel)) continue;
        silentBooks.forget(channel);
        sender.forget(channel);
        unsubscribeChannel(channel);
    }

    postUnsubscribed(symbols.map((item) => item.cmcId));
}

const idleWatch = new IdleWatch(IDLE_TIMEOUT_MS, () => {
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

    const ws = new WebSocket(WS_URL);
    socket = ws;
    idleWatch.start();

    ws.on("open", () => {
        if (socket !== ws) return;
        authenticated = false;
        SentChannels.clear();
        PendingSubscribes.clear();
        logger.info("socket open, authenticating");
        postState(threadId, exchange, WorkerState.Connected);

        authRequestId = nextRequestId();
        send({ params: { token: TOKEN }, id: authRequestId });

        clearInterval(pingTimer);
        pingTimer = setInterval(() => {
            send({ method: 7, id: nextRequestId() });
        }, PING_INTERVAL_MS);
    });

    ws.on("message", (raw) => {
        if (socket !== ws) return;
        idleWatch.touch();

        try {
            for (const parsed of parseFrames(raw)) {
                if (Value.Check(IdFrameSchema, parsed)) {
                    // Auth ack: flush every currently-held channel onto this connection.
                    if (parsed.id === authRequestId) {
                        authenticated = true;

                        for (const channel of ChannelStore.keys())
                            subscribeChannel(channel);
                        continue;
                    }

                    // Subscribe ack: mark the channel confirmed and report it upstream.
                    const acked = PendingSubscribes.get(parsed.id);

                    if (acked !== undefined) {
                        PendingSubscribes.delete(parsed.id);
                        const cmcId = ChannelStore.get(acked);

                        if (cmcId !== undefined) postSubscribed([cmcId]);
                        continue;
                    }
                }

                const push = parseBookPush(parsed);

                if (!push) continue;
                silentBooks.forget(push.channel);
                offerBook(push.channel, push.book);
            }
        } catch {
            // Ignore anything malformed; a bad frame must not crash the worker.
        }
    });

    ws.on("close", (code, reason) => {
        if (socket !== ws) return;
        idleWatch.stop();
        clearInterval(pingTimer);
        pingTimer = undefined;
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
        idleWatch.stop();
        clearInterval(pingTimer);
        clearTimeout(reconnectTimer);
        socket?.close();
        void publisher.close().finally(() => process.exit(0));
    }
});

subscribe(initialSymbols);

connect();
