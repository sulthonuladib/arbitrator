import { aot } from "elysia/plugin/aot/bun";

import {
    assertBuilt,
    compileTo,
    muteAotCoercionNotice,
} from "../../scripts/compile-target";

muteAotCoercionNotice();

const result = await Bun.build({
    entrypoints: [
        "./src/index.ts",
        "./src/workers/orderbooks/aster.ts",
        "./src/workers/orderbooks/binance.ts",
        "./src/workers/orderbooks/bitget.ts",
        "./src/workers/orderbooks/bybit.ts",
        "./src/workers/orderbooks/gate-io.ts",
        "./src/workers/orderbooks/htx.ts",
        "./src/workers/orderbooks/indodax.ts",
        "./src/workers/orderbooks/kucoin.ts",
        "./src/workers/orderbooks/lbank.ts",
        "./src/workers/orderbooks/mexc.ts",
        "./src/workers/orderbooks/mobee.ts",
        "./src/workers/orderbooks/okx.ts",
        "./src/workers/orderbooks/pintu.ts",
        "./src/workers/orderbooks/pluang.ts",
        "./src/workers/orderbooks/reku.ts",
        "./src/workers/orderbooks/tokocrypto.ts",
    ],
    root: "./src",
    target: "bun",
    plugins: [aot("./src/index.ts", { target: "bun" })],
    compile: compileTo("./dist/arbitrator-sender"),
});

assertBuilt(result, "sender");

console.log(result.outputs.map((output) => output.path).join("\n"));
