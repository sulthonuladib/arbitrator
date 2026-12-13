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
    controlError,
    decodeMiniTickers,
    MEXC_EXCHANGE_INFO_URL,
    MEXC_PRICES_URL,
    MEXC_WS_URL,
    pairFor,
    parseExchangeInfo,
    parsePricesRest,
    pingFrame,
    subscribeFrame,
} from "./mexc-wire";
import {
    createReconnectingSocket,
    type ReconnectingSocket,
    toBuffer,
} from "./socket";

/**
 * MEXC spot last price from the all-symbols `miniTickers` channel, filtered to
 * the held coins (see mexc-wire.ts for why not the 30-per-connection
 * per-symbol topic). (Un)subscribe never touches the socket: it only changes
 * the filter. Every (re)connect reloads the tradable list and the REST prices,
 * which seed the held coins because the channel only carries changes.
 */
const { exchange, threadId, symbols: initialSymbols } = bootstrap();
const logger = createLogger(`arbitrator/sender/ticker/${exchange}-${threadId}`);
const publisher = await createTickerPublisher(exchange);

/** `BTCUSDT` -> cmcId, every held coin. */
const Pairs = new Map<string, number>();
/** Held pairs MEXC does not list as trading; reported once, filtered out. */
const Rejected = new Set<string>();
let tradable = new Set<string>();
let prices = new Map<string, number>();

/** Seed listed pairs from the REST prices; reject (and report once) the rest. */
function admit(pairs: string[]): void {
    if (tradable.size === 0) return;
    const unknown: number[] = [];
    for (const pair of pairs) {
        const cmcId = Pairs.get(pair);
        if (cmcId === undefined) continue;
        if (!tradable.has(pair)) {
            if (!Rejected.has(pair)) unknown.push(cmcId);
            Rejected.add(pair);
            continue;
        }
        Rejected.delete(pair);
        const last = prices.get(pair);
        if (last !== undefined) publisher.set(cmcId, last);
    }
    if (unknown.length > 0)
        postError("mexc: pair not listed or not trading", unknown);
}

async function loadCatalog(): Promise<void> {
    const [info, ticker] = await Promise.all([
        fetch(MEXC_EXCHANGE_INFO_URL),
        fetch(MEXC_PRICES_URL),
    ]);
    if (!info.ok) throw new Error(`mexc exchangeInfo HTTP ${info.status}`);
    if (!ticker.ok) throw new Error(`mexc ticker/price HTTP ${ticker.status}`);
    const nextTradable = parseExchangeInfo(await info.json());
    if (nextTradable.size === 0)
        throw new Error("mexc exchangeInfo: empty list");
    tradable = nextTradable;
    prices = parsePricesRest(await ticker.json());
}

const socket: ReconnectingSocket = createReconnectingSocket({
    async url() {
        await loadCatalog();
        return MEXC_WS_URL;
    },
    heartbeat: { intervalMs: 20_000, frame: pingFrame },
    onOpen(handle, reconnected) {
        postState(
            threadId,
            exchange,
            reconnected ? WorkerState.Reconnected : WorkerState.Connected,
        );
        handle.send(subscribeFrame());
        admit([...Pairs.keys()]);
    },
    onMessage(data, isBinary) {
        if (!isBinary) {
            const error = controlError(data.toString());
            if (error) {
                logger.error(`subscribe failed: ${error}`);
                postError(`mexc: ${error}`);
            }
            return;
        }
        let ticks: ReturnType<typeof decodeMiniTickers>;
        try {
            ticks = decodeMiniTickers(toBuffer(data));
        } catch (error) {
            logger.error(
                `bad frame: ${error instanceof Error ? error.message : String(error)}`,
            );
            return;
        }
        for (const tick of ticks) {
            const cmcId = Pairs.get(tick.pair);
            if (cmcId !== undefined && !Rejected.has(tick.pair))
                publisher.set(cmcId, tick.price);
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
        const pair = pairFor(symbol);
        if (!Pairs.has(pair) || Rejected.delete(pair)) added.push(pair);
        Pairs.set(pair, cmcId);
    }
    admit(added);
    if (symbols.length > 0) postSubscribed(symbols.map((item) => item.cmcId));
}

function unsubscribe(symbols: SymbolSubscription[]): void {
    for (const { cmcId, symbol } of symbols) {
        const pair = pairFor(symbol);
        Pairs.delete(pair);
        Rejected.delete(pair);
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
