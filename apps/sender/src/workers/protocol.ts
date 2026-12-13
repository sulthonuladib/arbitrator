import { parentPort, workerData } from "node:worker_threads";

import {
    type NormalizedOrderbookEvent,
    Queues,
    type TickerBatchEvent,
    type SymbolSubscription,
    type WorkerCommand,
    type WorkerState,
    workerCommandSchema,
} from "@arbitrator/contracts";
import {
    ensurePublisher,
    ensureQueue,
    sendToQueueNow,
} from "@arbitrator/messaging";
import { Value } from "typebox/value";

/** Payload every orderbook worker is spawned with. */
export type WorkerBootstrap = {
    exchange: string;
    threadId: string;
    symbols: SymbolSubscription[];
};

export function bootstrap(): WorkerBootstrap {
    const data = workerData as WorkerBootstrap | undefined;
    if (!data?.exchange) {
        throw new Error(
            "worker must be spawned with workerData { exchange, threadId, symbols }",
        );
    }
    return data;
}

/** Receive validated control commands from the parent (postMessage only). */
export function onCommand(
    handler: (command: WorkerCommand) => void | Promise<void>,
): void {
    if (!parentPort) return;
    parentPort.on("message", (raw: unknown) => {
        if (!Value.Check(workerCommandSchema, raw)) return;
        void handler(raw);
    });
}

export function postState(
    threadId: string,
    exchange: string,
    state: WorkerState,
): void {
    parentPort?.postMessage({ type: "state", threadId, exchange, state });
}

export function postSubscribed(cmcIds: number[]): void {
    parentPort?.postMessage({ type: "subscribed", cmcIds });
}

export function postUnsubscribed(cmcIds: number[]): void {
    parentPort?.postMessage({ type: "unsubscribed", cmcIds });
}

export function postError(message: string, cmcIds?: number[]): void {
    parentPort?.postMessage({ type: "error", message, cmcIds });
}

export type OrderbookPublisher = {
    publish(update: {
        cmcId: number;
        asks: Array<[number, number]>;
        bids: Array<[number, number]>;
    }): void;
    close(): Promise<void>;
};

/**
 * Orderbook data leaves the worker directly over RabbitMQ (never postMessage).
 * The worker normalizes exchange-specific payloads; the exchange is the routing
 * key. One connection per worker keeps the data plane parallel across threads.
 */
export async function createOrderbookPublisher(
    exchange: string,
): Promise<OrderbookPublisher> {
    await ensurePublisher();

    const queue = Queues.orderbookFor(exchange);
    // The receiver declares these queues at its own boot, so a queue for an
    // exchange added while it is running does not exist yet — and a
    // `sendToQueue` to an undeclared queue is dropped by the broker without an
    // error. Asserting it here makes the first snapshot for a new exchange wait
    // in the queue instead of vanishing.
    await ensureQueue(queue);

    return {
        publish(update) {
            const event: NormalizedOrderbookEvent = {
                exchange,
                cmcId: update.cmcId,
                asks: update.asks,
                bids: update.bids,
            };
            // Persistent, direct-to-queue send: the broker keeps snapshots in the
            // receiver-declared `arbitrator.orderbook.<exchange>` queue even when no
            // receiver is connected. Still fire-and-forget on the channel; a snapshot
            // lost to a broken publish is superseded by the next.
            sendToQueueNow(queue, event, true);
        },
        async close() {
            // The connection is shared per worker thread; the thread exits on
            // shutdown, which tears the socket down. Nothing to drain here.
        },
    };
}

export type TickerPublisher = {
    /**
     * Record a coin's latest price (exchange quote currency, per exchange
     * ticker). Cheap and synchronous: call it on every push. Non-positive and
     * non-finite prices are ignored.
     */
    set(cmcId: number, price: number): void;
    /** Forget a coin (on unsubscribe) so a pending change is not sent. */
    remove(cmcId: number): void;
    /** Flush pending changes now and stop the timer. */
    close(): Promise<void>;
};

/**
 * Ticker data leaves the worker over RabbitMQ (ADR 0002), batched: `set` keeps
 * only the latest price per coin, and a timer sends one `TickerBatchEvent` per
 * interval holding the coins whose price changed since the last flush.
 *
 * Every `refreshIntervalMs` the flush also re-sends every known price, changed
 * or not. The receiver stamps each write, and the board reads that stamp as
 * "last confirmed by the feed": without the refresh a coin whose price simply
 * did not move would age out of the board while its feed is healthy. A coin
 * whose feed went silent (or that the worker dropped) stops being refreshed
 * and ages out, which is the point.
 */
export async function createTickerPublisher(
    exchange: string,
    flushIntervalMs = 1000,
    refreshIntervalMs = 30_000,
): Promise<TickerPublisher> {
    await ensurePublisher();

    const queue = Queues.tickerFor(exchange);
    // Same reason as the orderbook queue: a send to an undeclared queue is
    // dropped silently, and the receiver may not have seen this exchange yet.
    await ensureQueue(queue);

    const sent = new Map<number, number>();
    const pending = new Map<number, number>();
    let lastRefreshAt = Date.now();

    const flush = (): void => {
        const now = Date.now();
        if (now - lastRefreshAt >= refreshIntervalMs) {
            lastRefreshAt = now;
            for (const [cmcId, price] of sent) {
                if (!pending.has(cmcId)) pending.set(cmcId, price);
            }
        }
        if (pending.size === 0) return;
        const prices: TickerBatchEvent["prices"] = [];
        for (const [cmcId, price] of pending) {
            prices.push({ cmcId, price });
            sent.set(cmcId, price);
        }
        pending.clear();
        const event: TickerBatchEvent = { exchange, ts: now, prices };
        sendToQueueNow(queue, event, true);
    };

    const timer = setInterval(flush, flushIntervalMs);

    return {
        set(cmcId, price) {
            if (!Number.isFinite(price) || price <= 0) return;
            if (sent.get(cmcId) === price) {
                pending.delete(cmcId);
                return;
            }
            pending.set(cmcId, price);
        },
        remove(cmcId) {
            pending.delete(cmcId);
            sent.delete(cmcId);
        },
        async close() {
            clearInterval(timer);
            flush();
        },
    };
}
