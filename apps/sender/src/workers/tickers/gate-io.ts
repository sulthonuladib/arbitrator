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
    GATE_PAIRS_PER_FRAME,
    GATE_TICKERS_URL,
    GATE_WS_URL,
    pairFor,
    parseFrame,
    parseTickersRest,
    pingFrame,
    subscribeFrame,
    unsubscribeFrame,
} from "./gate-wire";
import {
    chunk,
    createReconnectingSocket,
    type ReconnectingSocket,
} from "./socket";

/**
 * Gate spot last price, `spot.tickers` per coin (see gate-wire.ts). Every
 * (re)connect first loads `GET /spot/tickers`: it seeds the held coins (the
 * channel only pushes changes) and is the list of valid pairs, so an unknown
 * pair is reported before it can fail a whole subscribe frame.
 */
const FRAME_GAP_MS = 200;

const { exchange, threadId, symbols: initialSymbols } = bootstrap();
const logger = createLogger(`arbitrator/sender/ticker/${exchange}-${threadId}`);
const publisher = await createTickerPublisher(exchange);

/** `BTC_USDT` -> cmcId, every held coin. */
const Pairs = new Map<string, number>();
/** Held pairs Gate does not list (or refused); not subscribed. */
const Rejected = new Set<string>();
/** Last REST snapshot: pair -> last price. Empty until the first load. */
let catalog = new Map<string, number>();
const outbox: string[] = [];
let outboxTimer: ReturnType<typeof setInterval> | undefined;

function enqueue(build: (pairs: string[]) => string, pairs: string[]): void {
    for (const batch of chunk(pairs, GATE_PAIRS_PER_FRAME))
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

/** Split pairs into listed (seeded) and unknown (rejected + reported). */
function admit(pairs: string[]): string[] {
    const valid: string[] = [];
    const unknown: number[] = [];
    for (const pair of pairs) {
        const cmcId = Pairs.get(pair);
        if (cmcId === undefined) continue;
        const last = catalog.get(pair);
        if (last === undefined) {
            if (!Rejected.has(pair)) unknown.push(cmcId);
            Rejected.add(pair);
            continue;
        }
        Rejected.delete(pair);
        publisher.set(cmcId, last);
        valid.push(pair);
    }
    if (unknown.length > 0) postError("gate: pair not listed", unknown);
    return valid;
}

async function loadCatalog(): Promise<void> {
    const response = await fetch(GATE_TICKERS_URL);
    if (!response.ok) throw new Error(`gate tickers HTTP ${response.status}`);
    const next = parseTickersRest(await response.json());
    if (next.size === 0) throw new Error("gate tickers: empty list");
    catalog = next;
}

const socket: ReconnectingSocket = createReconnectingSocket({
    async url() {
        await loadCatalog();
        return GATE_WS_URL;
    },
    heartbeat: { intervalMs: 20_000, frame: pingFrame },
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
        if (frame.type !== "failed") return;
        // The whole frame was refused: report the named pairs, resend the rest.
        const bad = new Set(frame.invalid);
        const rejectedIds: number[] = [];
        for (const pair of bad) {
            const cmcId = Pairs.get(pair);
            if (cmcId === undefined || Rejected.has(pair)) continue;
            Rejected.add(pair);
            publisher.remove(cmcId);
            rejectedIds.push(cmcId);
        }
        if (bad.size === 0 || rejectedIds.length > 0) {
            postError(
                `gate: ${frame.message}`,
                rejectedIds.length > 0 ? rejectedIds : undefined,
            );
        }
        if (bad.size === 0) return;
        const retry = frame.payload.filter(
            (pair) => !bad.has(pair) && Pairs.has(pair) && !Rejected.has(pair),
        );
        if (retry.length > 0) enqueue(subscribeFrame, retry);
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
