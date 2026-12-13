import { randomUUID } from "node:crypto";

import { type SymbolSubscription, WorkerState } from "@arbitrator/contracts";
import { createLogger } from "@arbitrator/logger";
import {
    WebSocketAPI,
    type WebSocketAPIMessage,
} from "@lbankcom/lbank-connector";

import {
    type LbankClientMessage,
    type LbankLevel,
    LBANK_WS_URL,
    MAX_PAIRS_PER_FRAME,
    chunkPairs,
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

/**
 * LBank's connector owns the socket and reconnects after a close; the V3
 * frames themselves come from `../lbank` (the connector's `market()` helpers
 * speak the retired V2 protocol).
 */
const socketClient = new WebSocketAPI<LbankClientMessage>(LBANK_WS_URL, {
    autoConnect: false,
    reconnectDelay: 2000,
    logger: {
        debug() {},
        info() {},
        warn() {},
        error(...args: unknown[]) {
            const error = args.find((arg) => arg instanceof Error);

            if (error) logger.error(`socket error: ${error.message}`);
        },
    },
    open: () => onOpen(),
    message: (message) => onMessage(message),
    close: () => onClose(),
});

/** One subscribe/unsubscribe frame per interval (10 pairs each). */
const SUBSCRIBE_INTERVAL_MS = 100;

/** At most one snapshot per coin is forwarded to RabbitMQ per interval. */
const SEND_INTERVAL_MS = 1000;

/** The server pings every 30 s; we ping it every 20 s. */
const PING_INTERVAL_MS = 20_000;
const WATCHDOG_INTERVAL_MS = 5000;

/**
 * LBank V3 silently stops pushing some depth subscriptions while the socket
 * stays up (measured: 5 of 20 liquid pairs went quiet within a minute, and
 * stayed quiet while their REST book changed every second). An unsub + sub on
 * the same socket brings a pair back within a second, so a pair with no push
 * for this long is resubscribed.
 */
const PAIR_STALE_MS = 20_000;

/** Nothing at all (not even a pong) for this long: the socket is dead. */
const SOCKET_STALE_MS = 60_000;

/** pair (`BTC_USDT`) -> cmcId. */
const PairStore = new Map<string, number>();

/** pair -> last depth push (or (re)subscribe) on the current connection. */
const LastDepthAt = new Map<string, number>();

/** pair -> newest book not yet published; flushed once per interval. */
const Latest = new Map<string, { asks: LbankLevel[]; bids: LbankLevel[] }>();

/** Pairs LBank rejected (40002 unknown symbol): never resubscribed. */
const Rejected = new Set<string>();

let lastFrameAt = Date.now();

/** Bumped on every (re)connect, so frames queued for a dead socket are dropped. */
let connection = 0;

const sleep = (ms: number): Promise<void> =>
    new Promise((resolve) => setTimeout(resolve, ms));

/** Serializes outbound frames so only one leaves per interval. */
let outbound: Promise<void> = Promise.resolve();

function sendSequentially(op: "sub" | "unsub", pairs: string[]): void {
    const queuedOn = connection;

    for (const chunk of chunkPairs(pairs, MAX_PAIRS_PER_FRAME)) {
        outbound = outbound
            .then(async () => {
                if (queuedOn !== connection || !socketClient.isConnected()) {
                    return;
                }

                const tid = randomUUID();
                socketClient.sendMessage(
                    op === "sub"
                        ? subscribeFrame(chunk, tid)
                        : unsubscribeFrame(chunk, tid),
                );
                await sleep(SUBSCRIBE_INTERVAL_MS);
            })
            .catch((cause: unknown) => {
                logger.error(`failed to ${op} ${chunk}: ${String(cause)}`);
            });
    }
}

function subscribe(symbols: SymbolSubscription[]): void {
    const pairs: string[] = [];

    for (const item of symbols) {
        const pair = pairForSymbol(item.symbol);
        PairStore.set(pair, item.cmcId);
        LastDepthAt.set(pair, Date.now());
        pairs.push(pair);
    }

    if (pairs.length > 0) sendSequentially("sub", pairs);

    if (symbols.length > 0) postSubscribed(symbols.map((item) => item.cmcId));
}

function unsubscribe(symbols: SymbolSubscription[]): void {
    const pairs: string[] = [];

    for (const item of symbols) {
        const pair = pairForSymbol(item.symbol);

        if (!PairStore.delete(pair)) continue;
        LastDepthAt.delete(pair);
        Latest.delete(pair);

        if (!Rejected.delete(pair)) pairs.push(pair);
    }

    if (pairs.length > 0) sendSequentially("unsub", pairs);
    postUnsubscribed(symbols.map((item) => item.cmcId));
}

function onOpen(): void {
    connection += 1;
    lastFrameAt = Date.now();
    postState(threadId, exchange, WorkerState.Connected);
    logger.info(`socket open, subscribing ${PairStore.size} pairs`);

    // Subscriptions do not survive a reconnect: replay everything held.
    const now = Date.now();
    const pairs = [...PairStore.keys()].filter((pair) => !Rejected.has(pair));

    for (const pair of pairs) LastDepthAt.set(pair, now);

    if (pairs.length > 0) sendSequentially("sub", pairs);
}

function onMessage(message: WebSocketAPIMessage): void {
    lastFrameAt = Date.now();
    const frame = parseFrame(message);

    if (!frame) return;

    if (frame.type === "ping") {
        socketClient.sendMessage(pongFrame(frame.ts));

        return;
    }

    if (frame.type === "depth") {
        if (!PairStore.has(frame.pair)) return;
        LastDepthAt.set(frame.pair, lastFrameAt);
        // Every push is a complete book: keep the newest, publish on the tick.
        Latest.set(frame.pair, { asks: frame.asks, bids: frame.bids });

        return;
    }

    if (frame.type === "ack" && frame.action === "sub" && frame.code !== 200) {
        Rejected.add(frame.pair);
        const cmcId = PairStore.get(frame.pair);
        const reason = `${frame.code} ${frame.message}`.trim();
        logger.error(`lbank rejected ${frame.pair}: ${reason}`);
        postError(
            `lbank subscribe rejected for ${frame.pair}: ${reason}`,
            cmcId === undefined ? undefined : [cmcId],
        );

        return;
    }

    if (frame.type === "invalid") {
        logger.error("lbank answered a request with a bare {} (frame dropped)");
    }

    if (frame.type === "unsupported") {
        logger.error(`lbank refused a frame as unsupported: ${frame.message}`);
    }
}

function onClose(): void {
    connection += 1;
    Latest.clear();
    postState(threadId, exchange, WorkerState.Reconnecting);
    logger.info("socket closed, reconnecting");
}

function flush(): void {
    for (const [pair, book] of Latest) {
        const cmcId = PairStore.get(pair);

        if (cmcId !== undefined) publisher.publish({ cmcId, ...book });
    }

    Latest.clear();
}

function watchdog(): void {
    if (!socketClient.isConnected()) return;
    const now = Date.now();

    if (now - lastFrameAt > SOCKET_STALE_MS) {
        logger.error(
            `no frame for ${Math.round((now - lastFrameAt) / 1000)}s, reconnecting`,
        );
        // The connector reconnects (and `onOpen` resubscribes) after a close.
        socketClient.ws?.terminate();

        return;
    }

    const silent: string[] = [];

    for (const pair of PairStore.keys()) {
        if (Rejected.has(pair)) continue;

        if (now - (LastDepthAt.get(pair) ?? 0) < PAIR_STALE_MS) continue;
        LastDepthAt.set(pair, now);
        silent.push(pair);
    }

    if (silent.length === 0) return;

    logger.info(`resubscribing ${silent.length} silent pairs`);
    sendSequentially("unsub", silent);
    sendSequentially("sub", silent);
}

const flushTimer = setInterval(flush, SEND_INTERVAL_MS);
const watchdogTimer = setInterval(watchdog, WATCHDOG_INTERVAL_MS);

const pingTimer = setInterval(() => {
    if (socketClient.isConnected()) {
        socketClient.sendMessage(pingFrame(Date.now()));
    }
}, PING_INTERVAL_MS);

onCommand((command) => {
    if (command.type === "subscribe") subscribe(command.symbols);

    if (command.type === "unsubscribe") unsubscribe(command.symbols);

    if (command.type === "shutdown") {
        clearInterval(flushTimer);
        clearInterval(watchdogTimer);
        clearInterval(pingTimer);
        socketClient.disconnect();
        void publisher.close().finally(() => process.exit(0));
    }
});

subscribe(initialSymbols);

socketClient.connect();
