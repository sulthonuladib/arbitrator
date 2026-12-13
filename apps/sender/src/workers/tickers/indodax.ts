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
    encodePing,
    encodeSubscribe,
    INDODAX_TICKER_ALL_URL,
    INDODAX_WS_URL,
    pairIdsFor,
    parseSummary,
    parseTickerAll,
} from "./indodax-wire";
import { createReconnectingSocket } from "./socket";

/**
 * Indodax last price (IDR). One `market:summary-24h` subscription carries every
 * market, one row per trade, so a single worker holds every subscribed coin
 * and drops the rest on arrival. Delta-only: each coin is seeded from
 * `ticker_all` on (re)connect and when it is added, and a coin `ticker_all`
 * does not list is reported as rejected. Wire details in `indodax-wire.ts`.
 */
const PING_INTERVAL_MS = 25_000;
const SEED_DEBOUNCE_MS = 200;

const { exchange, threadId, symbols: initialSymbols } = bootstrap();
const logger = createLogger(`arbitrator/sender/ticker/${exchange}-${threadId}`);
const publisher = await createTickerPublisher(exchange);

/** pairId (`btcidr`, plus aliases) -> cmcId. */
const Pairs = new Map<string, number>();
/** cmcId -> its pair ids, primary first. */
const Coins = new Map<number, string[]>();
/** Coins priced by the socket on this connection: a seed must not overwrite them. */
const Live = new Set<number>();
/** Coins already reported as unknown, so the report is not repeated on every seed. */
const Rejected = new Set<number>();

let requestId = 0;
let seedTimer: ReturnType<typeof setTimeout> | undefined;
let seedQueue = new Set<number>();

function scheduleSeed(cmcIds: Iterable<number>): void {
    for (const cmcId of cmcIds) seedQueue.add(cmcId);
    if (seedQueue.size === 0) return;
    seedTimer ??= setTimeout(() => {
        seedTimer = undefined;
        const batch = seedQueue;
        seedQueue = new Set();
        void seed(batch);
    }, SEED_DEBOUNCE_MS);
}

async function seed(cmcIds: Set<number>): Promise<void> {
    let prices: Map<string, number>;
    try {
        const response = await fetch(INDODAX_TICKER_ALL_URL);
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        prices = parseTickerAll(await response.json());
    } catch (error) {
        logger.warn(
            `ticker_all seed failed: ${error instanceof Error ? error.message : String(error)}`,
        );
        return;
    }
    if (prices.size === 0) return;
    const unknown: number[] = [];
    for (const cmcId of cmcIds) {
        const pairs = Coins.get(cmcId);
        if (!pairs) continue; // unsubscribed meanwhile
        const price = pairs
            .map((pair) => prices.get(pair))
            .find((value) => value !== undefined);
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
            `indodax: no IDR market for ${unknown.length} coin(s) in ticker_all`,
            unknown,
        );
    }
}

const socket = createReconnectingSocket({
    url: () => INDODAX_WS_URL,
    heartbeat: {
        intervalMs: PING_INTERVAL_MS,
        frame: () => encodePing(++requestId),
    },
    onOpen(ws, reconnected) {
        postState(
            threadId,
            exchange,
            reconnected ? WorkerState.Reconnected : WorkerState.Connected,
        );
        Live.clear();
        ws.send(encodeConnect(++requestId));
        ws.send(encodeSubscribe(++requestId));
        // Trades missed while disconnected are only recoverable from REST.
        scheduleSeed(Coins.keys());
    },
    onMessage(data) {
        for (const { pair, price } of parseSummary(data.toString())) {
            const cmcId = Pairs.get(pair);
            if (cmcId === undefined) continue;
            Live.add(cmcId);
            publisher.set(cmcId, price);
        }
    },
    onDrop(reason) {
        postState(threadId, exchange, WorkerState.Reconnecting);
        logger.warn(`socket dropped (${reason}), reconnecting`);
    },
});

function subscribe(symbols: SymbolSubscription[]): void {
    const added: number[] = [];
    for (const { cmcId, symbol } of symbols) {
        const pairs = pairIdsFor(cmcId, symbol);
        if (!Coins.has(cmcId)) added.push(cmcId);
        Coins.set(cmcId, pairs);
        // The primary id wins over another coin's alias.
        pairs.forEach((pair, index) => {
            if (index === 0 || !Pairs.has(pair)) Pairs.set(pair, cmcId);
        });
    }
    if (added.length > 0 && socket.isOpen()) scheduleSeed(added);
    if (symbols.length > 0) postSubscribed(symbols.map((item) => item.cmcId));
}

function unsubscribe(symbols: SymbolSubscription[]): void {
    for (const { cmcId } of symbols) {
        for (const pair of Coins.get(cmcId) ?? []) {
            if (Pairs.get(pair) === cmcId) Pairs.delete(pair);
        }
        Coins.delete(cmcId);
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
        socket.close();
        void publisher.close().finally(() => process.exit(0));
    }
});

subscribe(initialSymbols);
