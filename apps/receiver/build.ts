import { assertBuilt, compileTo } from "../../scripts/compile-target";

/**
 * One standalone executable, `dist/arbitrator-receiver` (see
 * `scripts/compile-target.ts` for `--target` / `--aot`). `src/bin.ts` picks the
 * role by flag: the supervisor by default, `--worker` for a worker. The
 * supervisor re-runs the same executable as its workers, so the runtime image
 * needs neither bun nor node_modules, and the Bun runtime is shipped once.
 */
const result = await Bun.build({
    entrypoints: ["./src/bin.ts"],
    target: "bun",
    compile: compileTo("./dist/arbitrator-receiver"),
});

assertBuilt(result, "receiver");

console.log(result.outputs.map((output) => output.path).join("\n"));
