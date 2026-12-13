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
import { REKU_WS_URL } from "../reku";
import {
    encodeHeartbeat,
    encodeJoin,
    parsePriceList,
    parseRead,
    REKU_PRICE_URL,
    rekuCode,
} from "./reku-wire";
import { createReconnectingSocket } from "./socket";

/**
 * Reku (lister slug `rekeningku-com`) last price (IDR). The Phoenix `market`
 * topic streams every coin as it trades, so one worker holds every subscribed
 * coin and drops the rest. Delta-only: coins are seeded from `/v2/price` on
 * (re)connect and when added, but that list covers only ~44 coins, so the
 * others wait for their first trade and an unknown ticker cannot be told
 * apart from a quiet one (no rejection is reported). Wire details in
 * `reku-wire.ts`.
 */
/** Phoenix closes a socket that sends no heartbeat for 60 s. */
const HEARTBEAT_MS = 30_000;
const SEED_DEBOUNCE_MS = 200;

const { exchange, threadId, symbols: initialSymbols } = bootstrap();
const logger = createLogger(`arbitrator/sender/ticker/${exchange}-${threadId}`);
const publisher = await createTickerPublisher(exchange);

/** Reku code (`BTC`) -> cmcId. */
const Codes = new Map<string, number>();
/** Coins priced by the socket on this connection: a seed must not overwrite them. */
const Live = new Set<number>();

let ref = 0;
const nextRef = () => String(++ref);
let seedTimer: ReturnType<typeof setTimeout> | undefined;
let seedQueue = new Set<string>();

function scheduleSeed(codes: Iterable<string>): void {
    for (const code of codes) seedQueue.add(code);
    if (seedQueue.size === 0) return;
    seedTimer ??= setTimeout(() => {
        seedTimer = undefined;
        const batch = seedQueue;
        seedQueue = new Set();
        void seed(batch);
    }, SEED_DEBOUNCE_MS);
}

async function seed(codes: Set<string>): Promise<void> {
    let prices: Map<string, number>;
    try {
        const response = await fetch(REKU_PRICE_URL);
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        prices = parsePriceList(await response.json());
    } catch (error) {
        logger.warn(
            `/v2/price seed failed: ${error instanceof Error ? error.message : String(error)}`,
        );
        return;
    }
    for (const code of codes) {
        const cmcId = Codes.get(code);
        const price = prices.get(code);
        if (cmcId === undefined || price === undefined || Live.has(cmcId)) {
            continue;
        }
        publisher.set(cmcId, price);
    }
}

const socket = createReconnectingSocket({
    url: () => REKU_WS_URL,
    heartbeat: {
        intervalMs: HEARTBEAT_MS,
        frame: () => encodeHeartbeat(nextRef()),
    },
    onOpen(ws, reconnected) {
        postState(
            threadId,
            exchange,
            reconnected ? WorkerState.Reconnected : WorkerState.Connected,
        );
        Live.clear();
        ws.send(encodeJoin(nextRef()));
        scheduleSeed(Codes.keys());
    },
    onMessage(data) {
        const read = parseRead(data.toString());
        if (read.type === "price") {
            const cmcId = Codes.get(read.code);
            if (cmcId === undefined) return;
            Live.add(cmcId);
            publisher.set(cmcId, read.price);
        } else if (read.type === "join" && !read.ok) {
            postError(`reku: market join refused: ${read.reason ?? ""}`);
        } else if (read.type === "close") {
            // The channel died under a live socket: rejoin.
            socket.send(encodeJoin(nextRef()));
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
        const code = rekuCode(symbol);
        if (Codes.get(code) !== cmcId) added.push(code);
        Codes.set(code, cmcId);
    }
    if (added.length > 0 && socket.isOpen()) scheduleSeed(added);
    if (symbols.length > 0) postSubscribed(symbols.map((item) => item.cmcId));
}

function unsubscribe(symbols: SymbolSubscription[]): void {
    for (const { cmcId, symbol } of symbols) {
        const code = rekuCode(symbol);
        if (Codes.get(code) === cmcId) Codes.delete(code);
        Live.delete(cmcId);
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
