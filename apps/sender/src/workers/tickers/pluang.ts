import { type SymbolSubscription, WorkerState } from "@arbitrator/contracts";
import { createLogger } from "@arbitrator/logger";

import {
    decodeFrame,
    encodeNamespaceConnect,
    encodePong,
    encodeRequest,
    rateLimitedTopic,
} from "../pluang";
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
    parsePrice,
    PLUANG_ORIGIN,
    PLUANG_TICKER_SOCKET_URL,
    priceTopic,
    TOPICS_PER_FRAME,
} from "./pluang-wire";
import { chunk, createReconnectingSocket } from "./socket";

/**
 * Pluang last price (IDR): one `asset_price:crypto:<TICKER>` topic per coin on
 * the unsigned socket.io feed, `midPrice` (Pluang is a broker quote). One
 * socket per worker; the adapter caps a worker at 40 coins because the server
 * refuses topics past ~46 with `rateLimitExceeded` (reported per coin). An
 * unknown ticker is accepted but never pushes, so a coin still unpriced
 * `SILENT_AFTER_MS` after its subscribe is reported (it stays subscribed in
 * case it is only quiet). Wire details in `pluang-wire.ts`.
 */
const SILENT_AFTER_MS = 120_000;

const { exchange, threadId, symbols: initialSymbols } = bootstrap();
const logger = createLogger(`arbitrator/sender/ticker/${exchange}-${threadId}`);
const publisher = await createTickerPublisher(exchange);

/** `asset_price:crypto:BTC` -> cmcId. */
const Topics = new Map<string, number>();
/** Coins priced since the last subscribe of their topic. */
const Priced = new Set<number>();
const Reported = new Set<number>();
/** cmcId -> when its topic was (re)sent; each coin has its own silence deadline. */
const SubscribedAt = new Map<number, number>();
/** socket.io namespace joined on the current connection. */
let ready = false;
let joinedOnce = false;

function send(method: "subscribe" | "unsubscribe", topics: string[]): void {
    if (!ready) return;
    for (const batch of chunk(topics, TOPICS_PER_FRAME)) {
        socket.send(encodeRequest(method, batch));
    }
    if (method !== "subscribe") return;
    const now = Date.now();
    for (const topic of topics) {
        const cmcId = Topics.get(topic);
        if (cmcId !== undefined) SubscribedAt.set(cmcId, now);
    }
}

/**
 * Report coins whose topic has been subscribed for `SILENT_AFTER_MS` without a
 * push. Per coin, so later subscribes do not postpone earlier coins' reports.
 */
const silenceTimer = setInterval(
    () => {
        if (!ready) return;
        const deadline = Date.now() - SILENT_AFTER_MS;
        const silent: number[] = [];
        for (const [cmcId, at] of SubscribedAt) {
            if (at > deadline || Priced.has(cmcId) || Reported.has(cmcId)) {
                continue;
            }
            Reported.add(cmcId);
            silent.push(cmcId);
        }
        if (silent.length === 0) return;
        postError(
            `pluang: no price for ${silent.length} coin(s) after ${SILENT_AFTER_MS / 1000}s (unknown ticker?)`,
            silent,
        );
    },
    Math.min(SILENT_AFTER_MS, 5_000),
);

const socket = createReconnectingSocket({
    url: () => PLUANG_TICKER_SOCKET_URL,
    headers: { Origin: PLUANG_ORIGIN },
    onOpen() {
        // engine.io is open; the socket.io namespace join follows on `0{...}`.
        ready = false;
    },
    onMessage(data, _isBinary, ws) {
        const frame = decodeFrame(data.toString());
        switch (frame.type) {
            case "ping":
                ws.send(encodePong());
                return;
            case "open":
                ws.send(encodeNamespaceConnect());
                return;
            case "namespace": {
                const reconnected = joinedOnce;
                joinedOnce = true;
                postState(
                    threadId,
                    exchange,
                    reconnected
                        ? WorkerState.Reconnected
                        : WorkerState.Connected,
                );
                ready = true;
                Priced.clear();
                send("subscribe", [...Topics.keys()]);
                return;
            }
            case "connect-error":
                postError(`pluang: ${frame.message}`);
                return;
            case "event": {
                const limited = rateLimitedTopic(frame);
                if (limited !== undefined) {
                    const cmcId = Topics.get(limited);
                    if (cmcId !== undefined && !Reported.has(cmcId)) {
                        Reported.add(cmcId);
                        postError(
                            `pluang: rate limit exceeded for ${limited}`,
                            [cmcId],
                        );
                    }
                    return;
                }
                const tick = parsePrice(frame);
                if (!tick) return;
                const cmcId = Topics.get(tick.topic);
                if (cmcId === undefined) return;
                Priced.add(cmcId);
                Reported.delete(cmcId);
                publisher.set(cmcId, tick.price);
                return;
            }
            default:
                return;
        }
    },
    onDrop(reason) {
        ready = false;
        postState(threadId, exchange, WorkerState.Reconnecting);
        logger.warn(`socket dropped (${reason}), reconnecting`);
    },
});

function subscribe(symbols: SymbolSubscription[]): void {
    const added: string[] = [];
    for (const { cmcId, symbol } of symbols) {
        const topic = priceTopic(symbol);
        if (Topics.get(topic) !== cmcId) added.push(topic);
        Topics.set(topic, cmcId);
    }
    if (added.length > 0) send("subscribe", added);
    if (symbols.length > 0) postSubscribed(symbols.map((item) => item.cmcId));
}

function unsubscribe(symbols: SymbolSubscription[]): void {
    const removed: string[] = [];
    for (const { cmcId, symbol } of symbols) {
        const topic = priceTopic(symbol);
        if (Topics.get(topic) === cmcId) {
            Topics.delete(topic);
            removed.push(topic);
        }
        Priced.delete(cmcId);
        Reported.delete(cmcId);
        SubscribedAt.delete(cmcId);
        publisher.remove(cmcId);
    }
    if (removed.length > 0) send("unsubscribe", removed);
    postUnsubscribed(symbols.map((item) => item.cmcId));
}

onCommand((command) => {
    if (command.type === "subscribe") subscribe(command.symbols);
    if (command.type === "unsubscribe") unsubscribe(command.symbols);
    if (command.type === "shutdown") {
        clearInterval(silenceTimer);
        socket.close();
        void publisher.close().finally(() => process.exit(0));
    }
});

subscribe(initialSymbols);
