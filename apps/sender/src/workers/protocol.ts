import { parentPort, workerData } from "node:worker_threads";

import {
    type JsonValue,
    type NormalizedOrderbookEvent,
    Queues,
    symbolSubscriptionSchema,
    type WorkerCommand,
    WorkerState,
    workerCommandSchema,
} from "@arbitrator/contracts";
import {
    ensurePublisher,
    ensureQueue,
    sendToQueueNow,
} from "@arbitrator/messaging";
import { type Static, Type } from "typebox";
import { Value } from "typebox/value";

import { BookOutbox } from "./book-outbox";

/** How often the parent is told which books were published. */
const REPORT_INTERVAL_MS = 1000;

/** Payload every orderbook worker is spawned with. */
const WorkerBootstrapSchema = Type.Object({
    exchange: Type.String({ minLength: 1 }),
    threadId: Type.String(),
    symbols: Type.Array(symbolSubscriptionSchema),
});

export type WorkerBootstrap = Static<typeof WorkerBootstrapSchema>;

export function bootstrap(): WorkerBootstrap {
    const data = workerData;

    if (!Value.Check(WorkerBootstrapSchema, data)) {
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
    parentPort.on("message", (raw: JsonValue) => {
        if (!Value.Check(workerCommandSchema, raw)) return;
        void handler(raw);
    });
}

/** This thread's books; there is one worker, so one outbox, per thread. */
let outbox: BookOutbox | undefined;

export function postState(
    threadId: string,
    exchange: string,
    state: WorkerState,
    partial = false,
): void {
    if (state !== WorkerState.Connected && !partial) outbox?.dropUnsent();
    parentPort?.postMessage({
        type: "state",
        threadId,
        exchange,
        state,
        partial,
    });
}

/**
 * For a worker with several sockets: `connected` when all of them are up, and
 * otherwise `partial` while some are. Such a worker also has to report the
 * coins of a socket that drops with `postStalled`.
 */
export function postSocketsState(
    threadId: string,
    exchange: string,
    up: readonly boolean[],
): void {
    const connected = up.every(Boolean);

    postState(
        threadId,
        exchange,
        connected ? WorkerState.Connected : WorkerState.Reconnecting,
        !connected && up.some(Boolean),
    );
}

/**
 * These coins' last published books no longer follow the exchange, though the
 * connection is up. Each counts as live again with its next published book.
 */
export function postStalled(cmcIds: number[]): void {
    if (cmcIds.length === 0) return;
    outbox?.forget(cmcIds);
    parentPort?.postMessage({ type: "stalled", cmcIds });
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

export type BookSides = {
    asks: Array<[number, number]>;
    bids: Array<[number, number]>;
};

export type OrderbookUpdate = BookSides & { cmcId: number };

export type OrderbookPublisher = {
    publish(update: OrderbookUpdate): void;
    close(): Promise<void>;
};

export async function createOrderbookPublisher(
    exchange: string,
): Promise<OrderbookPublisher> {
    await ensurePublisher();

    const queue = Queues.orderbookFor(exchange);
    await ensureQueue(queue);

    const books = new BookOutbox({
        send(update) {
            const event: NormalizedOrderbookEvent = {
                exchange,
                cmcId: update.cmcId,
                asks: update.asks,
                bids: update.bids,
            };

            return sendToQueueNow(queue, event, false);
        },
        report(published) {
            parentPort?.postMessage({ type: "published", books: published });
        },
    });

    outbox = books;
    setInterval(() => books.flush(), REPORT_INTERVAL_MS);

    return {
        publish: (update) => books.publish(update),
        async close() {
            // The connection is shared per worker thread; the thread exits on
            // shutdown, which tears the socket down. Nothing to drain here.
        },
    };
}
