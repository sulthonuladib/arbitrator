import { createLogger } from "@arbitrator/logger";
import { inAotBuild } from "elysia";

import { app } from "./app";

const logger = createLogger("arbitrator/sender");

export { app };

export default app;

if (!inAotBuild()) {
    app.listen(3002, ({ hostname, port }) => {
        logger.info(`listening on http://${hostname}:${port}`);
    });
}
