import { aot } from "elysia/plugin/aot/bun";

/**
 * Production bundle with Elysia **ahead-of-time** compilation.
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
    outdir: "./dist",
    target: "bun",
    plugins: [aot("./src/index.ts", { target: "bun" })],
});

if (!result.success) {
    for (const log of result.logs) console.error(log);
    process.exit(1);
}

/**
 * Worker threads are spawned by URL from the orchestrator, so each exchange
 * worker needs its own file in the runtime image (which copies only `dist`).
 * `root: "./src"` preserves the layout: `dist/workers/orderbooks/<name>.js`,
 * matching `resolveWorkerFile()` in `src/orchestrator/registry.ts`.
 */
const workers = await Bun.build({
    entrypoints: [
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
        // Ticker workers (maker signal board), `dist/workers/tickers/<name>.js`.
        ...[
            "binance",
            "bitget",
            "bybit",
            "gate-io",
            "indodax",
            "kucoin",
            "lbank",
            "mexc",
            "mobee",
            "okx",
            "pintu",
            "pluang",
            "reku",
            "tokocrypto",
        ].map((name) => `./src/workers/tickers/${name}.ts`),
    ],
    root: "./src",
    outdir: "./dist",
    target: "bun",
});

if (!workers.success) {
    for (const log of workers.logs) console.error(log);
    process.exit(1);
}

console.log(
    [...result.outputs, ...workers.outputs]
        .map((output) => `${output.path} | ${output.type}`)
        .join("\n"),
);
