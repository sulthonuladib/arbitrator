/**
 * Server entry for the synthetic benchmark. Used both JIT (`bun serve.ts`) and
 * as the AOT build entry, so `inAotBuild()` keeps the dry-run from listening.
 *
 * `app.ts` is generated and gitignored — run `bun .bench/synthetic/gen.ts 200`
 * first (or `build.ts`, which generates it on demand).
 */
import { inAotBuild } from "elysia";

import { app } from "./app";

export { app };

export default app;

if (!inAotBuild()) {
    app.listen(Number(process.env.PORT ?? 3301));
}
