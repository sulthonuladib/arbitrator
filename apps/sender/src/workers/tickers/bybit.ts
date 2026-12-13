import { type SymbolSubscription, WorkerState } from "@arbitrator/contracts";
import { createLogger } from "@arbitrator/logger";

import {
    bootstrap,
    createTickerPublisher,
    onCommand,
    postError,
    postState,
    postSubscribed,
    postUnsubscribed,
} from "../protocol";
import {
    BYBIT_ARGS_PER_FRAME,
    BYBIT_WS_URL,
    pairFor,
    parseFrame,
    pingFrame,
    subscribeFrame,
    unsubscribeFrame,
} from "./bybit-wire";
import {
    chunk,
    createReconnectingSocket,
    type ReconnectingSocket,
} from "./socket";

/**
 * Bybit spot last price, one `tickers.<PAIR>` topic per coin (see bybit-wire.ts).
 * A rejected pair is reported once and not retried until it is unsubscribed
 * and subscribed again; the rest of its frame is re-requested.
 */
const FRAME_GAP_MS = 100;

const { exchange, threadId, symbols: initialSymbols } = bootstrap();
const logger = createLogger(`arbitrator/sender/ticker/${exchange}-${threadId}`);
const publisher = await createTickerPublisher(exchange);

/** `BTCUSDT` -> cmcId, every held coin. */
const Pairs = new Map<string, number>();
/** Pairs Bybit refused; never re-requested. */
const Rejected = new Set<string>();
/** Subscribe `req_id` -> its pairs, so a failed frame can be retried without the bad one. */
const Pending = new Map<string, string[]>();
let requestId = 0;
const outbox: string[] = [];
let outboxTimer: ReturnType<typeof setInterval> | undefined;

function drain(): void {
    outboxTimer ??= setInterval(() => {
        const frame = outbox.shift();
        if (frame === undefined) {
            clearInterval(outboxTimer);
            outboxTimer = undefined;
            return;
        }
        if (!socket.send(frame)) outbox.unshift(frame);
    }, FRAME_GAP_MS);
}

function enqueueSubscribe(pairs: string[]): void {
    for (const batch of chunk(pairs, BYBIT_ARGS_PER_FRAME)) {
        const reqId = `s${++requestId}`;
        Pending.set(reqId, batch);
        outbox.push(subscribeFrame(batch, reqId));
    }
    drain();
}

function enqueueUnsubscribe(pairs: string[]): void {
    for (const batch of chunk(pairs, BYBIT_ARGS_PER_FRAME))
        outbox.push(unsubscribeFrame(batch));
    drain();
}

const live = () => [...Pairs.keys()].filter((pair) => !Rejected.has(pair));

const socket: ReconnectingSocket = createReconnectingSocket({
    url: () => BYBIT_WS_URL,
    heartbeat: { intervalMs: 20_000, frame: pingFrame },
    onOpen(_socket, reconnected) {
        postState(
            threadId,
            exchange,
            reconnected ? WorkerState.Reconnected : WorkerState.Connected,
        );
        outbox.length = 0;
        Pending.clear();
        enqueueSubscribe(live());
    },
    onMessage(data) {
        const frame = parseFrame(data.toString());
        if (frame.type === "tick") {
            const cmcId = Pairs.get(frame.pair);
            if (cmcId !== undefined) publisher.set(cmcId, frame.price);
            return;
        }
        if (frame.type === "ack") {
            if (frame.reqId) Pending.delete(frame.reqId);
            return;
        }
        if (frame.type !== "failed") return;
        const batch = (frame.reqId && Pending.get(frame.reqId)) || [];
        if (frame.reqId) Pending.delete(frame.reqId);
        if (frame.invalid.length === 0) {
            postError(`bybit: ${frame.message}`);
            return;
        }
        const bad = new Set(frame.invalid);
        const rejectedIds: number[] = [];
        for (const pair of bad) {
            const cmcId = Pairs.get(pair);
            if (cmcId === undefined || Rejected.has(pair)) continue;
            Rejected.add(pair);
            rejectedIds.push(cmcId);
        }
        if (rejectedIds.length > 0)
            postError(`bybit: ${frame.message}`, rejectedIds);
        const retry = batch.filter((pair) => !bad.has(pair) && Pairs.has(pair));
        if (retry.length > 0) enqueueSubscribe(retry);
    },
    onDrop(reason) {
        postState(threadId, exchange, WorkerState.Reconnecting);
        logger.warn(`socket dropped (${reason}), reconnecting`);
    },
});

function subscribe(symbols: SymbolSubscription[]): void {
    const added: string[] = [];
    for (const { cmcId, symbol } of symbols) {
        const pair = pairFor(symbol);
        // A re-subscribe of a rejected pair tries it again.
        if (!Pairs.has(pair) || Rejected.delete(pair)) added.push(pair);
        Pairs.set(pair, cmcId);
    }
    if (added.length > 0 && socket.isOpen()) enqueueSubscribe(added);
    if (symbols.length > 0) postSubscribed(symbols.map((item) => item.cmcId));
}

function unsubscribe(symbols: SymbolSubscription[]): void {
    const removed: string[] = [];
    for (const { cmcId, symbol } of symbols) {
        const pair = pairFor(symbol);
        if (Pairs.delete(pair) && !Rejected.delete(pair)) removed.push(pair);
        publisher.remove(cmcId);
    }
    if (removed.length > 0 && socket.isOpen()) enqueueUnsubscribe(removed);
    postUnsubscribed(symbols.map((item) => item.cmcId));
}

onCommand((command) => {
    if (command.type === "subscribe") subscribe(command.symbols);
    if (command.type === "unsubscribe") unsubscribe(command.symbols);
    if (command.type === "shutdown") {
        socket.close();
        void publisher.close().finally(() => process.exit(0));
    }
});

subscribe(initialSymbols);
