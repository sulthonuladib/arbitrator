import { createLogger } from "@arbitrator/logger";
import { Elysia } from "elysia";

import type { Orchestrator } from "../orchestrator/service";

const logger = createLogger("arbitrator/sender/orchestrator");

export const orchestratorPlugin = (orchestrator: Orchestrator) =>
    new Elysia({ name: "orchestrator" })
        .decorate({ orchestrator })
        .onStart(() => {
            // Eden rejects instead of returning an error tuple; the first
            // reconcile must not crash the server when lister is unreachable.
            void orchestrator.runReconcile().catch((cause: unknown) => {
                logger.error(
                    `initial reconcile failed: ${
                        cause instanceof Error ? cause.message : String(cause)
                    }`,
                );
            });
        });
