import { aot } from "elysia/plugin/aot/bun";

import {
    assertBuilt,
    compileTo,
    muteAotCoercionNotice,
} from "../../scripts/compile-target";
import { bundleClientSideResources } from "./src/bundler";

const AOT = true;

// Generate the browser assets (Tailwind CSS, bundled scripts) into ./public so
// the runtime image can serve them without a Tailwind toolchain.
await bundleClientSideResources();

muteAotCoercionNotice();

const result = await Bun.build({
    entrypoints: ["./src/main.ts"],
    target: "bun",
    plugins: AOT ? [aot("./src/main.ts", { target: "bun" })] : [],
    compile: compileTo("./dist/arbitrator-ui"),
});

assertBuilt(result, "ui");

console.log(result.outputs.map((output) => output.path).join("\n"));
