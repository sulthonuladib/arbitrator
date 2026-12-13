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
    KUCOIN_BULLET_URL,
    KUCOIN_SYMBOLS_PER_TOPIC,
    KUCOIN_SYMBOLS_URL,
    pairFor,
    parseBullet,
    parseFrame,
    parseSymbolsRest,
    pingFrame,
    subscribeFrame,
    unsubscribeFrame,
} from "./kucoin-wire";
import {
    chunk,
    createReconnectingSocket,
    type ReconnectingSocket,
} from "./socket";

/**
 * KuCoin spot last price, `/market/ticker:<up to 100 symbols>` (see
 * kucoin-wire.ts). Every (re)connect takes a fresh bullet token and the symbol
 * list; KuCoin acks unknown symbols and never pushes them, so they are
 * reported from the list instead of subscribed.
 */
/** 100 client messages per 10 s per connection. */
const FRAME_GAP_MS = 150;
/** Below the server's `pingInterval` (18 s at the time of writing). */
const PING_INTERVAL_MS = 15_000;

const { exchange, threadId, symbols: initialSymbols } = bootstrap();
const logger = createLogger(`arbitrator/sender/ticker/${exchange}-${threadId}`);
const publisher = await createTickerPublisher(exchange);

/** `BTC-USDT` -> cmcId, every held coin. */
const Pairs = new Map<string, number>();
/** Held symbols KuCoin does not list as tradable; not subscribed. */
const Rejected = new Set<string>();
let listed = new Set<string>();
const outbox: string[] = [];
let outboxTimer: ReturnType<typeof setInterval> | undefined;

function enqueue(build: (pairs: string[]) => string, pairs: string[]): void {
    for (const batch of chunk(pairs, KUCOIN_SYMBOLS_PER_TOPIC))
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

/** Keep the listed pairs; reject (and report once) the rest. */
function admit(pairs: string[]): string[] {
    const valid: string[] = [];
    const unknown: number[] = [];
    for (const pair of pairs) {
        const cmcId = Pairs.get(pair);
        if (cmcId === undefined) continue;
        if (!listed.has(pair)) {
            if (!Rejected.has(pair)) unknown.push(cmcId);
            Rejected.add(pair);
            continue;
        }
        Rejected.delete(pair);
        valid.push(pair);
    }
    if (unknown.length > 0)
        postError("kucoin: symbol not listed or not trading", unknown);
    return valid;
}

async function connectUrl(): Promise<string> {
    const [bullet, symbols] = await Promise.all([
        fetch(KUCOIN_BULLET_URL, { method: "POST" }),
        fetch(KUCOIN_SYMBOLS_URL),
    ]);
    if (!bullet.ok) throw new Error(`kucoin bullet HTTP ${bullet.status}`);
    if (!symbols.ok) throw new Error(`kucoin symbols HTTP ${symbols.status}`);
    const next = parseSymbolsRest(await symbols.json());
    if (next.size === 0) throw new Error("kucoin symbols: empty list");
    listed = next;
    return parseBullet(await bullet.json(), `${threadId}-${Date.now()}`).url;
}

const socket: ReconnectingSocket = createReconnectingSocket({
    url: connectUrl,
    heartbeat: { intervalMs: PING_INTERVAL_MS, frame: pingFrame },
    onOpen(_socket, reconnected) {
        postState(
            threadId,
            exchange,
            reconnected ? WorkerState.Reconnected : WorkerState.Connected,
        );
        outbox.length = 0;
        enqueue(subscribeFrame, admit([...Pairs.keys()]));
    },
    onMessage(data) {
        const frame = parseFrame(data.toString());
        if (frame.type === "tick") {
            const cmcId = Pairs.get(frame.pair);
            if (cmcId !== undefined) publisher.set(cmcId, frame.price);
            return;
        }
        if (frame.type === "error") {
            logger.error(`server error ${frame.message}`);
            postError(`kucoin: ${frame.message}`);
        }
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
        if (!Pairs.has(pair) || Rejected.delete(pair)) added.push(pair);
        Pairs.set(pair, cmcId);
    }
    if (added.length > 0 && socket.isOpen())
        enqueue(subscribeFrame, admit(added));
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
