import { describe, expect, test } from "bun:test";

import { decodeVolumeSignals, type VolumeSignals } from "./volume-signal";

const results: VolumeSignals = {
    computedAt: 1000,
    rate: 18_519,
    sizes: [500_000, 1_000_000],
    signals: [
        {
            cmcId: 7,
            buyExchangeId: 1,
            sellExchangeId: 2,
            buyExchangeSymbol: "A",
            sellExchangeSymbol: "A",
            bestSize: 600_000,
            bestProfit: 30_000,
            buyPrice: 10_000,
            sellPrice: 10_500,
            limitedBy: "depth",
            trades: [
                { profit: 25_000, buyPrice: 10_000, sellPrice: 10_500 },
                null,
            ],
            openedAt: 500,
            bookAt: 900,
        },
    ],
};

describe("volume signals", () => {
    test("round-trip through JSON", () => {
        expect(decodeVolumeSignals(JSON.stringify(results))).toEqual(results);
    });

    test("a missing or malformed value is undefined", () => {
        expect(decodeVolumeSignals(null)).toBeUndefined();
        expect(decodeVolumeSignals("nope")).toBeUndefined();
        expect(decodeVolumeSignals('{"signals":[]}')).toBeUndefined();
    });
});
