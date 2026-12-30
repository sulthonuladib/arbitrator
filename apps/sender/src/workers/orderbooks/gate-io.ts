import { type SymbolSubscription, WorkerState } from "@arbitrator/contracts";
import { createLogger } from "@arbitrator/logger";
import { DefaultLogger, WebsocketClient } from "gateio-api";

import { fetchGateBook, GATE_DEPTH, gateBook } from "../gate";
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

const { exchange, threadId, symbols: initialSymbols } = bootstrap();

const logger = createLogger(`arbitrator/sender/worker/${exchange}-${threadId}`);
const publisher = await createOrderbookPublisher(exchange);

const socketClient = new WebsocketClient(
    {},
    {
        ...DefaultLogger,
        info: () => {},
        trace: () => {},
        error: () => {},
    },
);

/** gate pair (e.g. `BTC_USDT`) -> cmcId. */
const PairStore = new Map<string, number>();

/**
 * Gate allows 200 order book requests per 10 s per IP, and every Gate worker
 * runs its own queue: one a second each leaves room for 20 workers.
 */
const REST_INTERVAL_MS = 1000;

const sender = new LatestSender(publisher);

/** Gate pushes a book only when it changes, so quiet coins start over REST. */
const silentBooks = new SilentBooks({
    fetchBook: fetchGateBook,
    onBook: offerBook,
    requestIntervalMs: REST_INTERVAL_MS,
    log: (message) => logger.warn(message),
});

const pairForSymbol = (symbol: string) => `${symbol.toUpperCase()}_USDT`;

const requestForPair = (pair: string) => ({
    topic: "spot.order_book",
    payload: [pair, String(GATE_DEPTH), "1000ms"],
});

function offerBook(pair: string, book: BookSides): void {
    const cmcId = PairStore.get(pair);

    if (cmcId === undefined) return;
    sender.offer(pair, () => ({ cmcId, ...book }));
}

function subscribe(symbols: SymbolSubscription[]): void {
    const requests = symbols.map((item) => {
        const pair = pairForSymbol(item.symbol);
        PairStore.set(pair, item.cmcId);

        return requestForPair(pair);
    });

    if (requests.length > 0) {
        socketClient.subscribe(requests, "spotV4");
        silentBooks.watch(symbols.map((item) => pairForSymbol(item.symbol)));
    }

    if (symbols.length > 0) {
        postSubscribed(symbols.map((item) => item.cmcId));
    }
}

function unsubscribe(symbols: SymbolSubscription[]): void {
    const requests = symbols.map((item) => {
        const pair = pairForSymbol(item.symbol);
        PairStore.delete(pair);
        silentBooks.forget(pair);
        sender.forget(pair);

        return requestForPair(pair);
    });

    if (requests.length > 0) {
        socketClient.unsubscribe(requests, "spotV4");
    }

    postUnsubscribed(symbols.map((item) => item.cmcId));
}

socketClient.on("open", () => {
    postState(threadId, exchange, WorkerState.Connected);
});

socketClient.on("update", (message) => {
    if (!("event" in message) || message.event !== "update") return;
    const { result } = message;

    if (!result.s) return;

    silentBooks.forget(result.s);
    offerBook(result.s, gateBook(result));
});

socketClient.on("reconnect", () => {
    postState(threadId, exchange, WorkerState.Reconnecting);
});

socketClient.on("reconnected", () => {
    postState(threadId, exchange, WorkerState.Connected);
    // Changes made while offline are not pushed again: recheck every coin.
    silentBooks.watch(PairStore.keys());
});

socketClient.on("close", () => {
    postState(threadId, exchange, WorkerState.Closed);
});

socketClient.on("exception", (error) => {
    postError(error instanceof Error ? error.message : String(error));
});

onCommand((command) => {
    if (command.type === "subscribe") subscribe(command.symbols);

    if (command.type === "unsubscribe") unsubscribe(command.symbols);

    if (command.type === "shutdown") {
        void publisher.close().finally(() => process.exit(0));
    }
});

subscribe(initialSymbols);
