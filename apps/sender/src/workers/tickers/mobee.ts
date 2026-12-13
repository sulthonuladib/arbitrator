import { randomUUID } from "node:crypto";

import { type SymbolSubscription, WorkerState } from "@arbitrator/contracts";
import { createLogger } from "@arbitrator/logger";

import { decodeFrame, encodeRequest, MOBEE_WS_URL } from "../mobee";
import {
    bootstrap,
    createTickerPublisher,
    onCommand,
    postError,
    postState,
    postSubscribed,
    postUnsubscribed,
} from "../protocol";
import { decodeMiniTickers, MINI_TICKER_TOPIC } from "./mobee-wire";
import { createReconnectingSocket, toBuffer } from "./socket";

/**
 * Mobee last price (IDR). The `mini_ticker` topic pushes a full snapshot of
 * every pair about every 3 s, so one worker holds every subscribed coin, drops
 * the rest, and needs no REST seed. After the first snapshot a coin missing
 * from it is reported as rejected. Wire details in `mobee-wire.ts`.
 */
const { exchange, threadId, symbols: initialSymbols } = bootstrap();
const logger = createLogger(`arbitrator/sender/ticker/${exchange}-${threadId}`);
const publisher = await createTickerPublisher(exchange);

/** Base ticker (`BTC`) -> cmcId. */
const Bases = new Map<string, number>();
/** Last full snapshot (base -> last), to price and validate new coins at once. */
let snapshot: Map<string, number> | undefined;
const Rejected = new Set<number>();

function check(bases: Iterable<string>): void {
    if (!snapshot) return;
    const unknown: number[] = [];
    for (const base of bases) {
        const cmcId = Bases.get(base);
        if (cmcId === undefined) continue;
        const price = snapshot.get(base);
        if (price !== undefined) {
            Rejected.delete(cmcId);
            publisher.set(cmcId, price);
        } else if (!Rejected.has(cmcId)) {
            Rejected.add(cmcId);
            unknown.push(cmcId);
        }
    }
    if (unknown.length > 0) {
        postError(
            `mobee: no IDR pair for ${unknown.length} coin(s) in mini_ticker`,
            unknown,
        );
    }
}

const socket = createReconnectingSocket({
    url: () => MOBEE_WS_URL,
    onOpen(ws, reconnected) {
        postState(
            threadId,
            exchange,
            reconnected ? WorkerState.Reconnected : WorkerState.Connected,
        );
        ws.send(encodeRequest(randomUUID(), "subscribe", [MINI_TICKER_TOPIC]));
    },
    onMessage(data) {
        const frame = decodeFrame(toBuffer(data));
        if (frame?.type === "ack" && frame.rejected.length > 0) {
            postError(
                `mobee: mini_ticker rejected: ${frame.rejected.map((item) => item.reason).join(", ")}`,
            );
            return;
        }
        if (frame?.type !== "event" || frame.topic !== MINI_TICKER_TOPIC)
            return;
        const prices = decodeMiniTickers(frame.payload);
        if (prices.size === 0) return;
        snapshot = prices;
        check(Bases.keys());
    },
    onDrop(reason) {
        postState(threadId, exchange, WorkerState.Reconnecting);
        logger.warn(`socket dropped (${reason}), reconnecting`);
    },
});

function subscribe(symbols: SymbolSubscription[]): void {
    const added: string[] = [];
    for (const { cmcId, symbol } of symbols) {
        const base = symbol.toUpperCase();
        Bases.set(base, cmcId);
        added.push(base);
    }
    check(added);
    if (symbols.length > 0) postSubscribed(symbols.map((item) => item.cmcId));
}

function unsubscribe(symbols: SymbolSubscription[]): void {
    for (const { cmcId, symbol } of symbols) {
        const base = symbol.toUpperCase();
        if (Bases.get(base) === cmcId) Bases.delete(base);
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
