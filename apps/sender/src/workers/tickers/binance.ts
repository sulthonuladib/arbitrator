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
    chunk,
    createReconnectingSocket,
    type ReconnectingSocket,
} from "./socket";

/**
 * Binance spot last price, one `<pair>@miniTicker` stream per coin on the
 * combined endpoint (`{ stream, data: { e: "24hrMiniTicker", s, c } }`, `c` =
 * last price, pushed once a second while it changes). One connection takes up
 * to 1024 streams and 5 incoming frames a second, so subscribes are batched and
 * paced. The worker never holds more than the adapter's capacity (200).
 *
 * The stream only pushes while a price moves, so a quiet coin would never be
 * priced: every connect and every subscribe seeds from `GET /api/v3/ticker/price`
 * (all symbols, one call), without overwriting a price the socket already sent
 * on this connection.
 */
const WS_URL = "wss://stream.binance.com:9443/stream";
const REST_PRICES_URL = "https://api.binance.com/api/v3/ticker/price";
const SEED_DEBOUNCE_MS = 200;
const STREAMS_PER_FRAME = 100;
const FRAME_GAP_MS = 300;

const { exchange, threadId, symbols: initialSymbols } = bootstrap();
const logger = createLogger(`arbitrator/sender/ticker/${exchange}-${threadId}`);
const publisher = await createTickerPublisher(exchange);

/** `BTCUSDT` -> cmcId. */
const Pairs = new Map<string, number>();
/** Pairs the socket has priced since the current connection opened. */
const Pushed = new Set<string>();
let seedTimer: ReturnType<typeof setTimeout> | undefined;
let requestId = 0;
const outbox: string[] = [];
let outboxTimer: ReturnType<typeof setInterval> | undefined;

const pairFor = (symbol: string) => `${symbol.toUpperCase()}USDT`;
const streamFor = (pair: string) => `${pair.toLowerCase()}@miniTicker`;

/** Queue control frames and drain them under Binance's 5 frames/s limit. */
function enqueue(method: "SUBSCRIBE" | "UNSUBSCRIBE", pairs: string[]): void {
    for (const batch of chunk(pairs, STREAMS_PER_FRAME)) {
        outbox.push(
            JSON.stringify({
                method,
                params: batch.map(streamFor),
                id: ++requestId,
            }),
        );
    }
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

/** Seed every held pair the socket has not priced yet (debounced). */
function scheduleSeed(): void {
    if (seedTimer) return;
    seedTimer = setTimeout(() => {
        seedTimer = undefined;
        void seed();
    }, SEED_DEBOUNCE_MS);
}

async function seed(): Promise<void> {
    try {
        const response = await fetch(REST_PRICES_URL, {
            signal: AbortSignal.timeout(10_000),
        });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const rows = (await response.json()) as Array<{
            symbol?: string;
            price?: string;
        }>;
        for (const row of rows) {
            if (!row.symbol || Pushed.has(row.symbol)) continue;
            const cmcId = Pairs.get(row.symbol);
            if (cmcId !== undefined) publisher.set(cmcId, Number(row.price));
        }
    } catch (error) {
        logger.warn(
            `price seed failed: ${error instanceof Error ? error.message : String(error)}`,
        );
    }
}

const socket: ReconnectingSocket = createReconnectingSocket({
    url: () => WS_URL,
    onOpen(_socket, reconnected) {
        postState(
            threadId,
            exchange,
            reconnected ? WorkerState.Reconnected : WorkerState.Connected,
        );
        // A fresh connection has no streams: replay everything.
        outbox.length = 0;
        Pushed.clear();
        enqueue("SUBSCRIBE", [...Pairs.keys()]);
        scheduleSeed();
    },
    onMessage(data) {
        const frame = JSON.parse(data.toString()) as {
            data?: { e?: string; s?: string; c?: string };
            error?: { msg?: string };
        };
        if (frame.error) {
            postError(`binance: ${frame.error.msg ?? "subscribe error"}`);
            return;
        }
        const tick = frame.data;
        if (tick?.e !== "24hrMiniTicker" || !tick.s) return;
        const cmcId = Pairs.get(tick.s);
        if (cmcId === undefined) return;
        Pushed.add(tick.s);
        publisher.set(cmcId, Number(tick.c));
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
        if (!Pairs.has(pair)) added.push(pair);
        Pairs.set(pair, cmcId);
    }
    if (added.length > 0 && socket.isOpen()) {
        enqueue("SUBSCRIBE", added);
        scheduleSeed();
    }
    if (symbols.length > 0) postSubscribed(symbols.map((item) => item.cmcId));
}

function unsubscribe(symbols: SymbolSubscription[]): void {
    const removed: string[] = [];
    for (const { cmcId, symbol } of symbols) {
        const pair = pairFor(symbol);
        if (Pairs.delete(pair)) removed.push(pair);
        Pushed.delete(pair);
        publisher.remove(cmcId);
    }
    if (removed.length > 0 && socket.isOpen()) enqueue("UNSUBSCRIBE", removed);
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
