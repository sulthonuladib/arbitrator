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
    LBANK_WS_URL,
    MAX_PAIRS_PER_FRAME,
    pairFor,
    parseFrame,
    pingFrame,
    pongFrame,
    subscribeFrame,
    unsubscribeFrame,
} from "./lbank-wire";
import {
    chunk,
    createReconnectingSocket,
    type ReconnectingSocket,
} from "./socket";

/**
 * LBank V3 spot last price, `tick` per coin (see lbank-wire.ts). LBank drops an
 * oversized or malformed frame without a word, so every subscribed pair waits
 * for its own ack: a pair not acked within ACK_TIMEOUT_MS is requested again,
 * and reported after MAX_ATTEMPTS. A 40002 (unknown pair) ack is reported at
 * once and never retried.
 */
const FRAME_GAP_MS = 150;
const ACK_TIMEOUT_MS = 10_000;
const MAX_ATTEMPTS = 3;

const { exchange, threadId, symbols: initialSymbols } = bootstrap();
const logger = createLogger(`arbitrator/sender/ticker/${exchange}-${threadId}`);
const publisher = await createTickerPublisher(exchange);

/** `BTC_USDT` -> cmcId, every held coin. */
const Pairs = new Map<string, number>();
/** Pairs LBank refused (or never acked); not re-requested. */
const Rejected = new Set<string>();
/** Subscribed pairs still waiting for their ack. */
const Pending = new Map<string, { sentAt: number; attempts: number }>();
let tid = 0;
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
    const now = Date.now();
    for (const pair of pairs) {
        const attempts = (Pending.get(pair)?.attempts ?? 0) + 1;
        Pending.set(pair, { sentAt: now, attempts });
    }
    for (const batch of chunk(pairs, MAX_PAIRS_PER_FRAME)) {
        outbox.push(subscribeFrame(batch, `s${++tid}`));
    }
    drain();
}

function enqueueUnsubscribe(pairs: string[]): void {
    for (const batch of chunk(pairs, MAX_PAIRS_PER_FRAME)) {
        outbox.push(unsubscribeFrame(batch, `u${++tid}`));
    }
    drain();
}

function reject(pairs: string[], message: string): void {
    const ids: number[] = [];
    for (const pair of pairs) {
        Pending.delete(pair);
        const cmcId = Pairs.get(pair);
        if (cmcId === undefined || Rejected.has(pair)) continue;
        Rejected.add(pair);
        publisher.remove(cmcId);
        ids.push(cmcId);
    }
    if (ids.length > 0) postError(`lbank: ${message}`, ids);
}

/** Re-request pairs whose ack never came (their frame was dropped). */
const watchdog = setInterval(() => {
    if (!socket.isOpen()) return;
    const now = Date.now();
    const retry: string[] = [];
    const giveUp: string[] = [];
    for (const [pair, { sentAt, attempts }] of Pending) {
        if (now - sentAt < ACK_TIMEOUT_MS) continue;
        if (attempts >= MAX_ATTEMPTS) giveUp.push(pair);
        else retry.push(pair);
    }
    if (giveUp.length > 0)
        reject(giveUp, `no subscribe ack after ${MAX_ATTEMPTS} attempts`);
    if (retry.length > 0) {
        logger.warn(`re-requesting ${retry.length} unacked pairs`);
        enqueueSubscribe(retry);
    }
}, ACK_TIMEOUT_MS / 2);

const socket: ReconnectingSocket = createReconnectingSocket({
    url: () => LBANK_WS_URL,
    heartbeat: { intervalMs: 20_000, frame: () => pingFrame(Date.now()) },
    onOpen(_socket, reconnected) {
        postState(
            threadId,
            exchange,
            reconnected ? WorkerState.Reconnected : WorkerState.Connected,
        );
        outbox.length = 0;
        Pending.clear();
        enqueueSubscribe(
            [...Pairs.keys()].filter((pair) => !Rejected.has(pair)),
        );
    },
    onMessage(data, _isBinary, handle) {
        const frame = parseFrame(data.toString());
        if (frame.type === "tick") {
            const cmcId = Pairs.get(frame.pair);
            if (cmcId !== undefined) publisher.set(cmcId, frame.price);
            return;
        }
        if (frame.type === "ping") {
            handle.send(pongFrame(frame.ts));
            return;
        }
        if (frame.type !== "ack" || frame.action !== "sub") return;
        if (frame.code === 200) Pending.delete(frame.pair);
        else
            reject(
                [frame.pair],
                `${frame.code} ${frame.message || frame.pair}`,
            );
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
        Pending.delete(pair);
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
        clearInterval(watchdog);
        socket.close();
        void publisher.close().finally(() => process.exit(0));
    }
});

subscribe(initialSymbols);
