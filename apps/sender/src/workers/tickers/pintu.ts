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
    encodeConnect,
    encodeSubscribe,
    parseRead,
    PINTU_WS_URL,
    pintuPair,
} from "./pintu-wire";
import { createReconnectingSocket } from "./socket";

/**
 * Pintu Pro last price (IDR). `market_tickers` sends every Pro pair within a
 * few seconds of the subscribe, then deltas, so one worker holds every
 * subscribed coin and needs no REST seed. The latest price of every pair is
 * cached, so a coin added later is priced at once; once the initial burst is
 * over (`WARMUP_MS`), a coin that never appeared is reported as rejected.
 * Wire details in `pintu-wire.ts`.
 */
const WARMUP_MS = 10_000;

const { exchange, threadId, symbols: initialSymbols } = bootstrap();
const logger = createLogger(`arbitrator/sender/ticker/${exchange}-${threadId}`);
const publisher = await createTickerPublisher(exchange);

/** `BTC-IDR` -> cmcId. */
const Pairs = new Map<string, number>();
/** `BTC-IDR` -> last, for every pair the feed has sent on this connection. */
const Cache = new Map<string, number>();
const Rejected = new Set<number>();

let requestId = 0;
let warm = false;
let warmTimer: ReturnType<typeof setTimeout> | undefined;

function check(pairs: Iterable<string>): void {
    if (!warm) return;
    const unknown: number[] = [];
    for (const pair of pairs) {
        const cmcId = Pairs.get(pair);
        if (cmcId === undefined || Cache.has(pair) || Rejected.has(cmcId)) {
            continue;
        }
        Rejected.add(cmcId);
        unknown.push(cmcId);
    }
    if (unknown.length > 0) {
        postError(
            `pintu: no Pro IDR market for ${unknown.length} coin(s) in market_tickers`,
            unknown,
        );
    }
}

const socket = createReconnectingSocket({
    url: () => PINTU_WS_URL,
    onOpen(ws, reconnected) {
        postState(
            threadId,
            exchange,
            reconnected ? WorkerState.Reconnected : WorkerState.Connected,
        );
        Cache.clear();
        warm = false;
        if (warmTimer) clearTimeout(warmTimer);
        warmTimer = setTimeout(() => {
            warm = true;
            check(Pairs.keys());
        }, WARMUP_MS);
        ws.send(encodeConnect(++requestId));
        ws.send(encodeSubscribe(++requestId));
    },
    onMessage(data, _isBinary, ws) {
        const read = parseRead(data.toString());
        if (read.ping) ws.send("{}");
        for (const error of read.errors) postError(`pintu: ${error}`);
        for (const [pair, price] of read.prices) {
            Cache.set(pair, price);
            const cmcId = Pairs.get(pair);
            if (cmcId === undefined) continue;
            Rejected.delete(cmcId);
            publisher.set(cmcId, price);
        }
    },
    onDrop(reason) {
        if (warmTimer) clearTimeout(warmTimer);
        postState(threadId, exchange, WorkerState.Reconnecting);
        logger.warn(`socket dropped (${reason}), reconnecting`);
    },
});

function subscribe(symbols: SymbolSubscription[]): void {
    const added: string[] = [];
    for (const { cmcId, symbol } of symbols) {
        const pair = pintuPair(symbol);
        Pairs.set(pair, cmcId);
        added.push(pair);
        const price = Cache.get(pair);
        if (price !== undefined) publisher.set(cmcId, price);
    }
    check(added);
    if (symbols.length > 0) postSubscribed(symbols.map((item) => item.cmcId));
}

function unsubscribe(symbols: SymbolSubscription[]): void {
    for (const { cmcId, symbol } of symbols) {
        const pair = pintuPair(symbol);
        if (Pairs.get(pair) === cmcId) Pairs.delete(pair);
        Rejected.delete(cmcId);
        publisher.remove(cmcId);
    }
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
