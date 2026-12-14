import { aot } from "elysia/plugin/aot/bun";

import { assertBuilt, compileTo } from "../../scripts/compile-target";

/**
 * Production executable with Elysia **ahead-of-time** compilation.
 *
 * `aot()` evaluates `src/index.ts` at build time (the entry exports `app`) and
 * emits precompiled route handlers, so the server does not JIT-compile routes on
 * the first request: lower startup time and lower peak memory. Side effects
 * (listen, scheduler, orchestrator bootstrap) are guarded with `inAotBuild()`.
 *
 * Runs unpatched on `elysia@2.0.0-rc.6`; the three rc.0 AOT-plugin bugs we used
 * to carry a `bun patch` for are fixed upstream (see
 * `docs/elysia-2-migration.md`).
 */
const result = await Bun.build({
    entrypoints: ["./src/index.ts"],
    target: "bun",
    plugins: [aot("./src/index.ts", { target: "bun" })],
    // A standalone executable: the runtime image needs neither bun nor
    // node_modules (see `scripts/compile-target.ts` for `--target`).
    compile: compileTo("./dist/arbitrator-lister"),
});

assertBuilt(result, "lister");

console.log(result.outputs.map((output) => output.path).join("\n"));
