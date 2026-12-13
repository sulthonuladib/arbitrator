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
    BITGET_ARGS_PER_FRAME,
    BITGET_WS_URL,
    pairFor,
    parseFrame,
    subscribeFrame,
    unsubscribeFrame,
} from "./bitget-wire";
import {
    chunk,
    createReconnectingSocket,
    type ReconnectingSocket,
} from "./socket";

/**
 * Bitget spot last price, one `ticker` arg per coin (see bitget-wire.ts). A
 * rejected instId fails alone (code 30001); it is reported once and not retried until it
 * is unsubscribed and subscribed again.
 */
const FRAME_GAP_MS = 150;

const { exchange, threadId, symbols: initialSymbols } = bootstrap();
const logger = createLogger(`arbitrator/sender/ticker/${exchange}-${threadId}`);
const publisher = await createTickerPublisher(exchange);

/** `BTCUSDT` -> cmcId, every held coin. */
const Pairs = new Map<string, number>();
/** Pairs Bitget refused; never re-requested. */
const Rejected = new Set<string>();
const outbox: string[] = [];
let outboxTimer: ReturnType<typeof setInterval> | undefined;

/** Queue control frames; Bitget allows 10 messages a second per connection. */
function enqueue(build: (pairs: string[]) => string, pairs: string[]): void {
    for (const batch of chunk(pairs, BITGET_ARGS_PER_FRAME))
        outbox.push(build(batch));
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

const socket: ReconnectingSocket = createReconnectingSocket({
    url: () => BITGET_WS_URL,
    heartbeat: { intervalMs: 25_000, frame: () => "ping" },
    onOpen(_socket, reconnected) {
        postState(
            threadId,
            exchange,
            reconnected ? WorkerState.Reconnected : WorkerState.Connected,
        );
        outbox.length = 0;
        enqueue(
            subscribeFrame,
            [...Pairs.keys()].filter((pair) => !Rejected.has(pair)),
        );
    },
    onMessage(data) {
        const frame = parseFrame(data.toString());
        if (frame.type === "tick") {
            const cmcId = Pairs.get(frame.pair);
            if (cmcId !== undefined) publisher.set(cmcId, frame.price);
            return;
        }
        if (frame.type !== "rejected") return;
        const cmcId =
            frame.pair === undefined ? undefined : Pairs.get(frame.pair);
        if (frame.pair === undefined || cmcId === undefined) {
            postError(`bitget: ${frame.message}`);
            return;
        }
        if (Rejected.has(frame.pair)) return;
        Rejected.add(frame.pair);
        postError(`bitget: ${frame.message}`, [cmcId]);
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
    if (added.length > 0 && socket.isOpen()) enqueue(subscribeFrame, added);
    if (symbols.length > 0) postSubscribed(symbols.map((item) => item.cmcId));
}

function unsubscribe(symbols: SymbolSubscription[]): void {
    const removed: string[] = [];
    for (const { cmcId, symbol } of symbols) {
        const pair = pairFor(symbol);
        if (Pairs.delete(pair) && !Rejected.delete(pair)) removed.push(pair);
        publisher.remove(cmcId);
    }
    if (removed.length > 0 && socket.isOpen())
        enqueue(unsubscribeFrame, removed);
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
