/**
 * AOT build of the synthetic app.
 *
 * Generates `app.ts` (gitignored) first if it is missing. Run from
 * `apps/lister`: `bun .bench/synthetic/build.ts`, then
 * `bun .bench/synthetic/dist/serve.js`.
 */
import { aot } from "elysia/plugin/aot/bun";

if (!(await Bun.file("./.bench/synthetic/app.ts").exists())) {
    await import("./gen.ts");
}

const started = performance.now();

const result = await Bun.build({
    entrypoints: ["./.bench/synthetic/serve.ts"],
    outdir: "./.bench/synthetic/dist",
    target: "bun",
    plugins: [aot("./.bench/synthetic/serve.ts", { target: "bun" })],
});

if (!result.success) {
    for (const log of result.logs) console.error(log);
    process.exit(1);
}

const size = result.outputs.reduce((total, output) => total + output.size, 0);

console.log(
    JSON.stringify({
        buildMs: Math.round(performance.now() - started),
        bytes: size,
        outputs: result.outputs.length,
    }),
);

process.exit(0);
