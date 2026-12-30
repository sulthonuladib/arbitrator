import { assertBuilt, compileTo } from "../../scripts/compile-target";

const result = await Bun.build({
    entrypoints: ["./src/index.ts"],
    target: "bun",
    compile: compileTo("./dist/arbitrator-engine"),
});

assertBuilt(result, "engine");

console.log(result.outputs.map((output) => output.path).join("\n"));
