import { describe, expect, test } from "bun:test";

import { mergeAsterAssets } from "./aster";

const body = (...data: Array<{ name: string; isStock?: boolean }>) => ({
    code: "000000",
    data,
});

describe("mergeAsterAssets", () => {
    test("a coin in one list only is closed in the other direction", () => {
        const networks = mergeAsterAssets(
            "ETH",
            body({ name: "ETH" }),
            body({ name: "ETH" }, { name: "BTC" }),
        );

        expect(
            networks.map((row) => [
                row.exchangeSymbol,
                row.depositEnabled,
                row.withdrawEnabled,
            ]),
        ).toEqual([
            ["ETH", true, true],
            ["BTC", false, true],
        ]);
    });

    test("skips tokenized stocks", () => {
        const stock = body({ name: "NVDAB", isStock: true });

        expect(mergeAsterAssets("BSC", stock, stock)).toEqual([]);
    });

    test("a failed answer throws instead of closing every coin", () => {
        expect(() =>
            mergeAsterAssets("BSC", body({ name: "BNB" }), {
                code: "100001",
                message: "system busy",
                data: null,
            }),
        ).toThrow("system busy");
    });
});
