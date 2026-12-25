import { parentPort, workerData } from "node:worker_threads";

import {
    type JsonValue,
    type NormalizedOrderbookEvent,
    Queues,
    symbolSubscriptionSchema,
    type WorkerCommand,
    type WorkerState,
    workerCommandSchema,
} from "@arbitrator/contracts";
import {
    ensurePublisher,
    ensureQueue,
    sendToQueueNow,
} from "@arbitrator/messaging";
import { type Static, Type } from "typebox";
import { Value } from "typebox/value";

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

export async function createOrderbookPublisher(
    exchange: string,
): Promise<OrderbookPublisher> {
    await ensurePublisher();

    const queue = Queues.orderbookFor(exchange);
    await ensureQueue(queue);

    return {
        publish(update) {
            const event: NormalizedOrderbookEvent = {
                exchange,
                cmcId: update.cmcId,
                asks: update.asks,
                bids: update.bids,
            };

            sendToQueueNow(queue, event, false);
        },
        async close() {
            // The connection is shared per worker thread; the thread exits on
            // shutdown, which tears the socket down. Nothing to drain here.
        },
    };
}
