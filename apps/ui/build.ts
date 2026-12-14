import { aot } from "elysia/plugin/aot/bun";

import { assertBuilt, compileTo } from "../../scripts/compile-target";
import { bundleClientSideResources } from "./src/bundler";

/**
 * AOT (`aot()` below) previously needed `patches/elysia@2.0.0-rc.0.patch`: stock
 * rc.0 stripped cookie signing that `ws/route.mjs` — pulled in by
 * `websocket()` for the signal/worker streams — still imported, and emitted a
 * bundle whose module order crashed at startup. Both are fixed in
 * `elysia@2.0.0-rc.6`, so the patch is gone.
 */
const AOT = true;

// Generate the browser assets (Tailwind CSS, bundled scripts) into ./public so
// the runtime image can serve them without a Tailwind toolchain.
await bundleClientSideResources();

// Compile the Elysia server into a standalone executable, with ahead-of-time
// compiled routes: `aot()` evaluates `src/main.ts` (exporting `app`) and emits
// the precompiled handlers, so the server skips per-route JIT compilation on
// the first request. `./public` stays on disk next to it (served by
// `staticPlugin`); the runtime image needs neither bun nor node_modules (see
// `scripts/compile-target.ts`).
const result = await Bun.build({
    entrypoints: ["./src/main.ts"],
    target: "bun",
    plugins: AOT ? [aot("./src/main.ts", { target: "bun" })] : [],
    compile: compileTo("./dist/arbitrator-ui"),
});

assertBuilt(result, "ui");

console.log(result.outputs.map((output) => output.path).join("\n"));
