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
 * Runs unpatched on `elysia@2.0.0-rc.9`; the three rc.0 AOT-plugin bugs we used
 * to carry a `bun patch` for are fixed upstream (see
 * `docs/elysia-2-migration.md`).
 */
/**
 * One standalone executable for the orchestrator and every exchange worker.
 *
 * Each exchange worker is an extra entrypoint, embedded inside the executable;
 * `root: "./src"` keeps the layout, so each adapter's literal
 * `"./workers/orderbooks/<name>.ts"` (`createWorker` in
 * `src/orchestrator/registry.ts`) resolves to the embedded copy, in a plain
 * compile and with `--aot` alike. The runtime image needs neither bun nor
 * node_modules (see `scripts/compile-target.ts`).
 */
const result = await Bun.build({
    entrypoints: [
        "./src/index.ts",
        "./src/workers/orderbooks/binance.ts",
        "./src/workers/orderbooks/bitget.ts",
        "./src/workers/orderbooks/bybit.ts",
        "./src/workers/orderbooks/gate-io.ts",
        "./src/workers/orderbooks/indodax.ts",
        "./src/workers/orderbooks/kucoin.ts",
        "./src/workers/orderbooks/lbank.ts",
        "./src/workers/orderbooks/mexc.ts",
        "./src/workers/orderbooks/mobee.ts",
        "./src/workers/orderbooks/okx.ts",
        "./src/workers/orderbooks/pintu.ts",
        "./src/workers/orderbooks/pluang.ts",
        "./src/workers/orderbooks/reku.ts",
        "./src/workers/orderbooks/tokocrypto.ts",
    ],
    root: "./src",
    target: "bun",
    plugins: [aot("./src/index.ts", { target: "bun" })],
    compile: compileTo("./dist/arbitrator-sender"),
});

assertBuilt(result, "sender");

console.log(result.outputs.map((output) => output.path).join("\n"));
