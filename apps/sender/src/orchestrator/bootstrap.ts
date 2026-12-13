import { createLogger } from "@arbitrator/logger";

import { createListerGateway, type ListerClient } from "./lister";
import {
    type SpawnWorker,
    WorkerPool,
    spawnThreadWorker,
    spawnTickerWorker,
} from "./pool";
import type { WorkerAdapter } from "./registry";
import { Orchestrator, type OrchestratorOptions } from "./service";
import { tickerAdapters } from "./ticker-registry";

const logger = createLogger("arbitrator/sender/orchestrator");

/**
 * Worker reconnection/retry is the worker's own concern: it retries its exchange
 * socket internally and reports its state up, which fans out as a status push
 * over `/exchanges/ws`. So a worker failure is deliberately NOT turned into a
 * metadata reconcile — only real `metadata.changed` events and start/stop do.
 *
 * The pool callbacks below only exist so thread-level events land in the sender
 * logs; a worker that dies is respawned by the pool, not by a reconcile.
 * `onChanged` forwards every pool mutation to the orchestrator's subscribers.
 */
type Feed = {
    /** Log tag: `orderbook` or `ticker`. */
    name: string;
    spawn: SpawnWorker;
    adapters?: Record<string, WorkerAdapter>;
    idPrefix?: string;
    syncLegs?: OrchestratorOptions["syncLegs"];
};

function build(lister: ListerClient, feed: Feed): Orchestrator {
    const holder: { current: Orchestrator | undefined } = {
        current: undefined,
    };

    const pool = new WorkerPool(
        feed.spawn,
        {
            // A dead thread can only be recovered by the parent, but never for an
            // exchange the user has since stopped.
            shouldRespawn: (slug) => holder.current?.isStarted(slug) ?? false,
            onChanged: () => holder.current?.handlePoolChanged(),
            onWorkerEvent: (workerId, event) => {
                if (typeof event !== "object" || event === null) return;
                const record = event as Record<string, unknown>;
                if (record.type === "error") {
                    logger.error(
                        `[${workerId}] worker reported: ${String(record.message)}`,
                    );
                    return;
                }
                if (record.type === "state") {
                    logger.info(`[${workerId}] state=${String(record.state)}`);
                }
            },
            onWorkerFailure: (workerId, exchangeSlug, code) => {
                logger.error(
                    `[${workerId}] ${feed.name} worker died unexpectedly (${exchangeSlug}) exitCode=${code ?? "unknown"}`,
                );
            },
        },
        undefined,
        { adapters: feed.adapters, idPrefix: feed.idPrefix },
    );

    const orchestrator = new Orchestrator(
        pool,
        createListerGateway(lister),
        undefined,
        { adapters: feed.adapters, syncLegs: feed.syncLegs },
    );
    holder.current = orchestrator;
    return orchestrator;
}

/** Orderbook workers -> `opportunity` legs (the taker signal board). */
export function createOrchestrator(lister: ListerClient): Orchestrator {
    return build(lister, { name: "orderbook", spawn: spawnThreadWorker });
}

/**
 * Ticker (last price) workers -> `price_gap` legs (the maker signal board).
 * Its own started set and pool; the same reconciler.
 */
export function createTickerOrchestrator(lister: ListerClient): Orchestrator {
    return build(lister, {
        name: "ticker",
        spawn: spawnTickerWorker,
        adapters: tickerAdapters,
        idPrefix: "ticker:",
        syncLegs: (gateway, exchangeIds) => gateway.syncPriceGaps(exchangeIds),
    });
}
