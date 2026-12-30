import { createLogger } from "@arbitrator/logger";

import { createListerGateway, type ListerClient } from "./lister";
import { WorkerPool, spawnThreadWorker } from "./pool";
import { Orchestrator } from "./service";
import { redisStartedStore } from "./started-store";

const logger = createLogger("arbitrator/sender/orchestrator");

export function createOrchestrator(lister: ListerClient): Orchestrator {
    let current: Orchestrator | undefined;

    const pool = new WorkerPool(spawnThreadWorker, {
        // A dead thread can only be recovered by the parent, but never for an
        // exchange the user has since stopped.
        shouldRespawn: (slug) => current?.isStarted(slug) ?? false,
        onChanged: () => current?.handlePoolChanged(),
        onWorkerEvent: (workerId, event, exchangeSlug) => {
            current?.handleWorkerEvent(workerId, exchangeSlug, event);

            if (event.type === "error") {
                logger.error(`[${workerId}] worker reported: ${event.message}`);

                return;
            }

            if (event.type === "state") {
                logger.info(`[${workerId}] state=${event.state}`);
            }
        },
        onWorkerFailure: (workerId, exchangeSlug, code) => {
            logger.error(
                `[${workerId}] worker died unexpectedly (${exchangeSlug}) exitCode=${code ?? "unknown"}`,
            );
        },
    });

    const orchestrator = new Orchestrator(
        pool,
        createListerGateway(lister),
        undefined,
        redisStartedStore,
    );

    current = orchestrator;

    return orchestrator;
}
