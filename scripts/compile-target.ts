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

export function compileTo(outfile: string): Bun.CompileBuildOptions {
    const target = compileTarget();
    const aot = process.argv.includes("--aot");

    const options: Bun.CompileBuildOptions =
        target === undefined ? { outfile } : { outfile, target };

    return aot ? { ...options, aot } : options;
}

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

const AOT_COERCION_NOTICE =
    /^\[elysia-aot\]: \d+ sealed validator slots? (?:carries|carry) a coercion\/codec schema;/;

/**
 * Drop Elysia's build-end notice about coerced schemas. It fires for every
 * numeric/boolean `params`, `query` or `body` field, which is by design here,
 * and the 422 body still names the field. Any other warning passes through;
 * `ELYSIA_AOT_VERBOSE=1` prints the affected routes.
 */
export function muteAotCoercionNotice(): void {
    const warn = console.warn;

    console.warn = (...args) => {
        if (AOT_COERCION_NOTICE.test(String(args[0]))) return;

        warn(...args);
    };
}
