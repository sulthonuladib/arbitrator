import { assertBuilt, compileTo } from "../../scripts/compile-target";

const result = await Bun.build({
    entrypoints: ["./src/bin.ts"],
    target: "bun",
    compile: compileTo("./dist/arbitrator-receiver"),
});

assertBuilt(result, "receiver");

console.log(result.outputs.map((output) => output.path).join("\n"));
