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
import { createReconnectingSocket, type ReconnectingSocket } from "./socket";
import {
    encodeSubscribe,
    parseProducts,
    parseRead,
    TOKOCRYPTO_PRODUCTS_URL,
    TOKOCRYPTO_TICKER_HOSTS,
    tokocryptoPair,
} from "./tokocrypto-wire";

/**
 * Tokocrypto last price (IDR). IDR markets live on two Binance-compatible
 * hosts; each gets one socket subscribed to `!miniTicker@arr` (changed symbols
 * once a second), so one worker holds every subscribed coin and drops the
 * rest (the legacy host also relays Binance global pairs). Changed-only:
 * coins are seeded from `get-products` on (re)connect and when added, and a
 * coin that list does not carry is reported as rejected. Wire details in
 * `tokocrypto-wire.ts`.
 */
const SEED_DEBOUNCE_MS = 200;

const { exchange, threadId, symbols: initialSymbols } = bootstrap();
const logger = createLogger(`arbitrator/sender/ticker/${exchange}-${threadId}`);
const publisher = await createTickerPublisher(exchange);

/** `BTCIDR` -> cmcId. */
const Pairs = new Map<string, number>();
/** Coins priced by a socket since its connect: a seed must not overwrite them. */
const Live = new Set<number>();
const Rejected = new Set<number>();

let requestId = 0;
let seedTimer: ReturnType<typeof setTimeout> | undefined;
let seedQueue = new Set<string>();

function scheduleSeed(pairs: Iterable<string>): void {
    for (const pair of pairs) seedQueue.add(pair);
    if (seedQueue.size === 0) return;
    seedTimer ??= setTimeout(() => {
        seedTimer = undefined;
        const batch = seedQueue;
        seedQueue = new Set();
        void seed(batch);
    }, SEED_DEBOUNCE_MS);
}

async function seed(pairs: Set<string>): Promise<void> {
    let prices: Map<string, number>;
    try {
        const response = await fetch(TOKOCRYPTO_PRODUCTS_URL);
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        prices = parseProducts(await response.json());
    } catch (error) {
        logger.warn(
            `get-products seed failed: ${error instanceof Error ? error.message : String(error)}`,
        );
        return;
    }
    if (prices.size === 0) return;
    const unknown: number[] = [];
    for (const pair of pairs) {
        const cmcId = Pairs.get(pair);
        if (cmcId === undefined) continue;
        const price = prices.get(pair);
        if (price === undefined) {
            if (!Rejected.has(cmcId)) unknown.push(cmcId);
            continue;
        }
        Rejected.delete(cmcId);
        if (!Live.has(cmcId)) publisher.set(cmcId, price);
    }
    if (unknown.length > 0) {
        for (const cmcId of unknown) Rejected.add(cmcId);
        postError(
            `tokocrypto: no IDR market for ${unknown.length} coin(s) in get-products`,
            unknown,
        );
    }
}

const open = new Set<string>();

function openSocket(url: string): ReconnectingSocket {
    return createReconnectingSocket({
        url: () => url,
        onOpen(ws, reconnected) {
            open.add(url);
            // One state for the worker: connected once both hosts are up.
            if (open.size === TOKOCRYPTO_TICKER_HOSTS.length) {
                postState(
                    threadId,
                    exchange,
                    reconnected
                        ? WorkerState.Reconnected
                        : WorkerState.Connected,
                );
            }
            ws.send(encodeSubscribe(++requestId));
            // A gap on either host can only be recovered from REST.
            scheduleSeed(Pairs.keys());
        },
        onMessage(data) {
            const read = parseRead(data.toString());
            if (read.type === "error") {
                postError(`tokocrypto: ${read.message} (${url})`);
                return;
            }
            if (read.type !== "prices") return;
            for (const [pair, price] of read.prices) {
                const cmcId = Pairs.get(pair);
                if (cmcId === undefined) continue;
                Live.add(cmcId);
                publisher.set(cmcId, price);
            }
        },
        onDrop(reason) {
            open.delete(url);
            postState(threadId, exchange, WorkerState.Reconnecting);
            logger.warn(`socket ${url} dropped (${reason}), reconnecting`);
        },
    });
}

const sockets = TOKOCRYPTO_TICKER_HOSTS.map(openSocket);

function subscribe(symbols: SymbolSubscription[]): void {
    const added: string[] = [];
    const invalid: number[] = [];
    for (const { cmcId, symbol } of symbols) {
        const pair = tokocryptoPair(symbol);
        if (!pair) {
            invalid.push(cmcId);
            continue;
        }
        if (Pairs.get(pair) !== cmcId) added.push(pair);
        Pairs.set(pair, cmcId);
    }
    if (invalid.length > 0) {
        postError("tokocrypto: ticker is not a valid stream symbol", invalid);
    }
    if (added.length > 0 && open.size > 0) scheduleSeed(added);
    if (symbols.length > 0) postSubscribed(symbols.map((item) => item.cmcId));
}

function unsubscribe(symbols: SymbolSubscription[]): void {
    for (const { cmcId, symbol } of symbols) {
        const pair = tokocryptoPair(symbol);
        if (pair && Pairs.get(pair) === cmcId) Pairs.delete(pair);
        Live.delete(cmcId);
        Rejected.delete(cmcId);
        publisher.remove(cmcId);
    }
    postUnsubscribed(symbols.map((item) => item.cmcId));
}

onCommand((command) => {
    if (command.type === "subscribe") subscribe(command.symbols);
    if (command.type === "unsubscribe") unsubscribe(command.symbols);
    if (command.type === "shutdown") {
        for (const socket of sockets) socket.close();
        void publisher.close().finally(() => process.exit(0));
    }
});

subscribe(initialSymbols);
