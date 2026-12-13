/**
 * Lister with **both** AOT layers stacked:
 *  1. `elysia/plugin/aot/bun` precompiles route handlers/schemas at bundle time
 *     (no `new Function` at runtime),
 *  2. Bun's native AOT compiler (`compile: { aot: true }`) turns the whole
 *     program into machine code in one executable — no interpreter, no JIT.
 *
 * Run: bun .bench/build-compiled.ts
 */
import { aot } from "elysia/plugin/aot/bun";

const started = performance.now();

const result = await Bun.build({
    entrypoints: ["./src/index.ts"],
    outdir: "./.bench/bin",
    target: "bun",
    // SAFETY: `compile.aot` is newer than the installed Bun typings; this
    // bench only runs on a Bun build that has the AOT compiler.
    compile: {
        aot: true,
        outfile: "./.bench/bin/lister-aot",
    } as any,
    plugins: [aot("./src/index.ts", { target: "bun" })],
});

if (!result.success) {
    for (const log of result.logs) console.error(log);
    process.exit(1);
}

console.log(
    JSON.stringify({
        buildMs: Math.round(performance.now() - started),
        outputs: result.outputs.map(
            (output) => `${output.path} | ${output.size}`,
        ),
    }),
);

process.exit(0);
