import { aot } from "elysia/plugin/aot/bun";

const started = performance.now();

const result = await Bun.build({
    entrypoints: ["./.bench/synthetic/serve.ts"],
    outdir: "./.bench/synthetic/dist-compiled",
    target: "bun",
    // SAFETY: `compile.aot` is newer than the installed Bun typings; this
    // bench only runs on a Bun build that has the AOT compiler.
    compile: {
        aot: true,
        outfile: "./.bench/synthetic/dist-compiled/synthetic-aot",
    } as any,
    plugins: [aot("./.bench/synthetic/serve.ts", { target: "bun" })],
});

if (!result.success) {
    for (const l of result.logs) console.error(l);
    process.exit(1);
}

console.log(
    JSON.stringify({ buildMs: Math.round(performance.now() - started) }),
);

process.exit(0);
