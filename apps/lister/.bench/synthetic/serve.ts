import { inAotBuild } from "elysia";

import { app } from "./app";

export { app };

export default app;

if (!inAotBuild()) {
    app.listen(Number(process.env.PORT ?? 3301));
}
