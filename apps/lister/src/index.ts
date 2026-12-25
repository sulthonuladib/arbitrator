import { inAotBuild } from "elysia";

import { app } from "./app";
import { SettingsStore } from "./core/settings/settings";
import { startLastPriceScheduler } from "./last-price/last-price.scheduler";
import { logger } from "./logger";

export { app };

export default app;

void SettingsStore.syncCache().catch((error) => {
    logger.warn(`settings cache sync failed: ${String(error)}`);
});

if (!inAotBuild()) {
    startLastPriceScheduler();

    app.listen(3001, ({ hostname, port }) => {
        logger.info(`listening on http://${hostname}:${port}`);
    });
}
