import { aot } from "elysia/plugin/aot/bun";

import {
    assertBuilt,
    compileTo,
    muteAotCoercionNotice,
} from "../../scripts/compile-target";

muteAotCoercionNotice();

const result = await Bun.build({
    entrypoints: ["./src/index.ts"],
    target: "bun",
    plugins: [aot("./src/index.ts", { target: "bun" })],
    // A standalone executable: the runtime image needs neither bun nor
    // node_modules (see `scripts/compile-target.ts` for `--target`).
    compile: compileTo("./dist/arbitrator-lister"),
});

assertBuilt(result, "lister");

console.log(result.outputs.map((output) => output.path).join("\n"));
