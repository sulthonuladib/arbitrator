import { describe, expect, test } from "bun:test";

import type { VolumeSignals } from "@arbitrator/contracts";

import type { OpportunityRouteKey } from "./opportunity.constants";
import type { OpportunityVolumeInput } from "./opportunity.schema";
import { legKey, listAtVolume, type SignalLeg } from "./opportunity.volume";

const exchange = (id: number, baseCurrency: "usdt" | "idr") => ({
    id,
    name: `Exchange ${id}`,
    slug: `exchange-${id}`,
    logo: "",
    baseCurrency,
});

const leg = (cmcId: number, route: OpportunityRouteKey): SignalLeg => ({
    cmcId,
    route,
    buyExchangeId: 1,
    sellExchangeId: 2,
    buyExchangeSymbol: "A",
    sellExchangeSymbol: "A",
    buyExchange: exchange(1, "usdt"),
    sellExchange: exchange(2, "idr"),
    coin: { id: cmcId, cmcId, name: "Coin", symbol: "A", logo: "" },
});

const signal = (
    cmcId: number,
    values: Partial<VolumeSignals["signals"][number]>,
): VolumeSignals["signals"][number] => ({
    cmcId,
    buyExchangeId: 1,
    sellExchangeId: 2,
    buyExchangeSymbol: "A",
    sellExchangeSymbol: "A",
    bestSize: 1_000_000,
    bestProfit: 50_000,
    buyPrice: 100,
    sellPrice: 105,
    limitedBy: "price",
    trades: [null, null],
    openedAt: 5,
    bookAt: 9,
    ...values,
});

/** Coin 1 is small with a high percentage, coin 2 big with a low one. */
const results: VolumeSignals = {
    computedAt: 10,
    rate: 18_000,
    sizes: [500_000, 2_000_000],
    signals: [
        signal(1, {
            bestSize: 200_000,
            bestProfit: 20_000,
            trades: [{ profit: 10_000, buyPrice: 100, sellPrice: 102 }, null],
        }),
        signal(2, {
            bestSize: 8_000_000,
            bestProfit: 160_000,
            trades: [
                { profit: 12_500, buyPrice: 10, sellPrice: 10.25 },
                { profit: 48_000, buyPrice: 10, sellPrice: 10.24 },
            ],
        }),
        // Costs money at 2 million, and its route is not wanted any more.
        signal(3, {
            trades: [
                { profit: 1000, buyPrice: 1, sellPrice: 1.002 },
                { profit: -900, buyPrice: 1, sellPrice: 0.999 },
            ],
        }),
        signal(4, {}),
    ],
};

const legs = new Map(
    [leg(1, "usdt-idr"), leg(2, "usdt-usdt"), leg(3, "usdt-idr")].map((row) => [
        legKey(row),
        row,
    ]),
);

const list = (input: Partial<OpportunityVolumeInput> = {}) =>
    listAtVolume(
        { volume: "best", orderBy: "profitPercentage", ...input },
        results,
        legs,
    );

const coins = (input: Partial<OpportunityVolumeInput>) =>
    list(input).signals.map(({ cmcId }) => cmcId);

describe("listAtVolume", () => {
    test("the best volume is each route's own", () => {
        const { signals, computedAt, sizes } = list();

        expect(computedAt).toBe(10);
        expect(sizes).toEqual([500_000, 2_000_000]);
        // Coin 4 has no route: its exchange was stopped.
        expect(signals.map(({ cmcId }) => cmcId)).toEqual([1, 3, 2]);
        expect(signals[2]).toMatchObject({
            buyVolume: 8_000_000,
            sellVolume: 8_160_000,
            profitVolume: 160_000,
            profitPercentage: 0.02,
            profits: [12_500, 48_000],
            openedAt: 5,
        });
    });

    test("a fixed volume leaves out what loses money or does not fit", () => {
        const { signals } = list({ volume: "2000000" });

        expect(signals).toHaveLength(1);
        expect(signals[0]).toMatchObject({
            cmcId: 2,
            buyPrice: 10,
            sellPrice: 10.24,
            buyVolume: 2_000_000,
            sellVolume: 2_048_000,
            profitPercentage: 0.024,
        });
    });

    test("sorts, filters and limits", () => {
        expect(coins({ orderBy: "profitVolume" })).toEqual([2, 3, 1]);
        expect(coins({ minimumProfit: 50_000 })).toEqual([3, 2]);
        expect(coins({ route: "usdt-usdt" })).toEqual([2]);
        expect(coins({ route: ["usdt-usdt", "usdt-idr"], limit: 1 })).toEqual([
            1,
        ]);
    });

    test("a volume the engine did not work out has no signals", () => {
        expect(coins({ volume: "750000" })).toEqual([]);
    });

    test("says when the engine is not running", () => {
        expect(
            listAtVolume(
                { volume: "best", orderBy: "profitVolume" },
                undefined,
                legs,
            ),
        ).toEqual({ computedAt: null, sizes: [], signals: [] });
    });
});
