import { Elysia } from "elysia";

import type { Orchestrator } from "../orchestrator/service";

export const orchestratorPlugin = (orchestrator: Orchestrator) =>
    new Elysia({ name: "orchestrator" })
        .decorate({ orchestrator })
        .onStart(() => {
            // In the background: it waits for lister when that is not up yet.
            void orchestrator.resume();
        });
