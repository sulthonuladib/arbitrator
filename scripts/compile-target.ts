/**
 * Shared by every app's `build.ts`: which platform the standalone executable
 * (`Bun.build({ compile })`) is built for.
 *
 * No flag builds for the machine running the build, so a local `bun run build`
 * gives an executable you can run in place (`./dist/arbitrator-<app>`). The
 * Dockerfiles build on Bun's Alpine image, so the host target is already musl
 * and the binary runs on plain Alpine with no Bun installed.
 *
 *   bun run build --target=bun-linux-x64-musl   # cross-compile (plain only)
 *   bun run build --aot   # experimental native AOT (Bun canary); host only,
 *                         # it cannot cross-compile
 *
 * By default a compiled executable embeds the Bun runtime and the bundle; the
 * JavaScript still runs on JavaScriptCore's JIT, as with `bun dist/index.js`,
 * so it changes packaging (one file, no `bun` or `node_modules` at runtime),
 * not throughput. `--aot` compiles to machine code instead.
 */

const COMPILE_TARGETS = new Set<string>([
    "bun-linux-x64",
    "bun-linux-x64-glibc",
    "bun-linux-x64-musl",
    "bun-linux-x64-baseline",
    "bun-linux-x64-baseline-musl",
    "bun-linux-arm64",
    "bun-linux-arm64-glibc",
    "bun-linux-arm64-musl",
]);

function isCompileTarget(value: string): value is Bun.Build.CompileTarget {
    return COMPILE_TARGETS.has(value);
}

/**
 * The `compile` option of a `Bun.build`: an executable at `outfile`, for the
 * `--target=<bun-…>` of the build or, without one, for this machine. (`target`
 * is left out rather than `undefined`: Bun rejects an explicit `undefined`.)
 */
export function compileTo(outfile: string): Bun.CompileBuildOptions {
    const target = compileTarget();
    const aot = process.argv.includes("--aot");

    const options: Bun.CompileBuildOptions =
        target === undefined ? { outfile } : { outfile, target };

    return aot ? { ...options, aot } : options;
}

/**
 * The `--target=<bun-…>` argument of the build, or `undefined` (host).
 * An unknown target fails the build instead of silently building for the host.
 */
function compileTarget(): Bun.Build.CompileTarget | undefined {
    const arg = process.argv.find((value) => value.startsWith("--target="));

    if (arg === undefined) return undefined;

    const target = arg.slice("--target=".length);

    if (!isCompileTarget(target)) {
        throw new Error(
            `unknown compile target ${target}; expected one of ${[...COMPILE_TARGETS].join(", ")}`,
        );
    }

    return target;
}

/** Fail the build loudly: `Bun.build` reports errors as logs, not a throw. */
export function assertBuilt(result: Bun.BuildOutput, name: string): void {
    if (result.success) return;

    for (const log of result.logs) console.error(log);

    throw new Error(`build failed: ${name}`);
}
