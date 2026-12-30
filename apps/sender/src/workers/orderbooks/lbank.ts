import { randomUUID } from "node:crypto";

import { type SymbolSubscription, WorkerState } from "@arbitrator/contracts";
import { createLogger } from "@arbitrator/logger";

import {
    type LbankLevel,
    MAX_PAIRS_PER_FRAME,
    chunkPairs,
    pairForSymbol,
    subscribeFrame,
    unsubscribeFrame,
} from "../lbank";
import { type LbankDataFrame, LbankSocket } from "../lbank-socket";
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

const socket = new LbankSocket({
    onOpen: () => onOpen(),
    onFrame: (frame) => onFrame(frame),
    onClose: () => onClose(),
    log: logger,
});

/** One subscribe/unsubscribe frame per interval (10 pairs each). */
const SUBSCRIBE_INTERVAL_MS = 100;

/** At most one snapshot per coin is forwarded to RabbitMQ per interval. */
const SEND_INTERVAL_MS = 1000;

const WATCHDOG_INTERVAL_MS = 5000;

/**
 * LBank sends some coins one book and then nothing, though their price moves.
 * A coin silent for this long is asked for again, which is answered with a
 * fresh book (and does not make later pushes arrive twice).
 */
const PAIR_STALE_MS = 10_000;

/** pair (`BTC_USDT`) -> cmcId. */
const PairStore = new Map<string, number>();

/** pair -> last depth push (or (re)subscribe) on the current connection. */
const LastDepthAt = new Map<string, number>();

/** pair -> newest book not yet published; flushed once per interval. */
const Latest = new Map<string, { asks: LbankLevel[]; bids: LbankLevel[] }>();

/** Pairs LBank rejected (40002 unknown symbol): never resubscribed. */
const Rejected = new Set<string>();

/** Bumped on every (re)connect, so frames queued for an old one are dropped. */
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
                if (queuedOn !== connection || !socket.isConnected()) return;

                const tid = randomUUID();
                socket.send(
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
    postState(threadId, exchange, WorkerState.Connected);
    logger.info(`socket open, subscribing ${PairStore.size} pairs`);

    // Subscriptions do not survive a reconnect: replay everything held.
    const now = Date.now();
    const pairs = [...PairStore.keys()].filter((pair) => !Rejected.has(pair));

    for (const pair of pairs) LastDepthAt.set(pair, now);

    if (pairs.length > 0) sendSequentially("sub", pairs);
}

function onFrame(frame: LbankDataFrame): void {
    if (frame.type === "depth") {
        if (!PairStore.has(frame.pair)) return;
        LastDepthAt.set(frame.pair, Date.now());
        // Every push is a complete book: keep the newest, publish on the tick.
        Latest.set(frame.pair, { asks: frame.asks, bids: frame.bids });

        return;
    }

    if (frame.type === "ack" && frame.action === "sub" && frame.code !== 200) {
        Rejected.add(frame.pair);
        // Its last book must not go out as a new one on the next tick.
        Latest.delete(frame.pair);
        const cmcId = PairStore.get(frame.pair);

        if (cmcId !== undefined) postStalled([cmcId]);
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
    // On a late connection every coin looks silent, and asking gets it closed.
    if (!socket.isResponsive()) return;
    const now = Date.now();
    const silent: string[] = [];

    for (const pair of PairStore.keys()) {
        if (Rejected.has(pair)) continue;

        if (now - (LastDepthAt.get(pair) ?? 0) < PAIR_STALE_MS) continue;
        LastDepthAt.set(pair, now);
        silent.push(pair);
    }

    if (silent.length === 0) return;

    // Asking again is enough: no `unsub` is needed first.
    sendSequentially("sub", silent);
}

const flushTimer = setInterval(flush, SEND_INTERVAL_MS);
const watchdogTimer = setInterval(watchdog, WATCHDOG_INTERVAL_MS);

onCommand((command) => {
    if (command.type === "subscribe") subscribe(command.symbols);

    if (command.type === "unsubscribe") unsubscribe(command.symbols);

    if (command.type === "shutdown") {
        clearInterval(flushTimer);
        clearInterval(watchdogTimer);
        socket.close();
        void publisher.close().finally(() => process.exit(0));
    }
});

subscribe(initialSymbols);

socket.connect();
