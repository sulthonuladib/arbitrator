import { type SymbolSubscription, WorkerState } from "@arbitrator/contracts";
import { createLogger } from "@arbitrator/logger";
import {
    type WsMessagePartialBookDepthEventRaw,
    WebsocketClient,
} from "binance";

import { LatestSender } from "../latest-sender";
import {
    bootstrap,
    createOrderbookPublisher,
    onCommand,
    postError,
    postState,
    postSubscribed,
    postUnsubscribed,
} from "../protocol";

const { exchange, threadId, symbols: initialSymbols } = bootstrap();

const logger = createLogger(`arbitrator/sender/worker/${exchange}-${threadId}`);
const publisher = await createOrderbookPublisher(exchange);

const socketClient = new WebsocketClient(
    {},
    {
        info: () => {},
        trace: () => {},
        error: () => {},
    },
);

/** Every stream goes to the SDK's main spot connection. */
const WS_KEY = "main";

/** binance stream topic (also `data.streamName`) -> cmcId. */
const ChannelStore = new Map<string, number>();

const sender = new LatestSender(publisher);

const toLevel = (row: [string | number, string | number]): [number, number] => [
    Number(row[0]),
    Number(row[1]),
];

const pairForSymbol = (symbol: string) => `${symbol.toUpperCase()}USDT`;
const topicForPair = (pair: string) => `${pair.toLowerCase()}@depth20@1000ms`;

function subscribe(symbols: SymbolSubscription[]): void {
    const topics: string[] = [];

    for (const item of symbols) {
        const topic = topicForPair(pairForSymbol(item.symbol));
        ChannelStore.set(topic, item.cmcId);
        topics.push(topic);
    }

    if (topics.length > 0) {
        // One request for the whole batch: Binance allows 5 messages a second.
        void socketClient.subscribe(topics, WS_KEY);
        postSubscribed(symbols.map((item) => item.cmcId));
    }
}

function unsubscribe(symbols: SymbolSubscription[]): void {
    const topics: string[] = [];

    for (const item of symbols) {
        const topic = topicForPair(pairForSymbol(item.symbol));

        if (ChannelStore.delete(topic)) {
            sender.forget(topic);
            topics.push(topic);
        }
    }

    if (topics.length > 0) {
        void socketClient.unsubscribe(topics, WS_KEY);
    }

    postUnsubscribed(symbols.map((item) => item.cmcId));
}

socketClient.on("open", () => {
    postState(threadId, exchange, WorkerState.Connected);
    logger.info("socket open, subscribing");
});

socketClient.on("message", (event) => {
    // SAFETY: this client only subscribes partial book depth streams.
    const data = event as WsMessagePartialBookDepthEventRaw;
    const topic = data.streamName;
    const cmcId = ChannelStore.get(topic);

    if (cmcId === undefined) return;

    sender.offer(topic, () => ({
        cmcId,
        asks: data.asks.map(toLevel),
        bids: data.bids.map(toLevel),
    }));
});

socketClient.on("reconnecting", () => {
    postState(threadId, exchange, WorkerState.Reconnecting);
    logger.info(`socket closed, reconnecting`);
});

socketClient.on("reconnected", () => {
    postState(threadId, exchange, WorkerState.Connected);
    logger.info("socket reconnected, resubscribing");
});

socketClient.on("close", () => {
    postState(threadId, exchange, WorkerState.Closed);
    logger.info(`socket closed`);
});

socketClient.on("exception", (error) => {
    postError(error instanceof Error ? error.message : String(error));
    logger.error(
        `socket exception: ${error instanceof Error ? error.message : String(error)}`,
    );
});

onCommand((command) => {
    if (command.type === "subscribe") subscribe(command.symbols);

    if (command.type === "unsubscribe") unsubscribe(command.symbols);

    if (command.type === "shutdown") {
        void publisher.close().finally(() => process.exit(0));
    }
});

subscribe(initialSymbols);
