import { describe, expect, test } from "bun:test";

import {
    type DesiredMarket,
    type ExistingMarket,
    diffMarkets,
    retireMappedMarketIds,
} from "./import";

const existing = (
    overrides: Partial<ExistingMarket> & {
        id: number;
        cryptocurrencyId: number;
    },
): ExistingMarket => ({
    exchangeId: 1,
    exchangeSymbol: "BTC",
    tradeEnabled: true,
    ...overrides,
});

const desired = (
    overrides: Partial<DesiredMarket> & { cryptocurrencyId: number },
): DesiredMarket => ({
    exchangeId: 1,
    exchangeSymbol: "BTC",
    tradeEnabled: true,
    ...overrides,
});

describe("diffMarkets", () => {
    test("creates only listings lister does not have", () => {
        const diff = diffMarkets(
            [existing({ id: 10, cryptocurrencyId: 1 })],
            [
                desired({ cryptocurrencyId: 1 }),
                desired({ cryptocurrencyId: 2, exchangeSymbol: "ETH" }),
            ],
        );

        expect(diff.create).toEqual([
            desired({ cryptocurrencyId: 2, exchangeSymbol: "ETH" }),
        ]);
        expect(diff.matched.map((entry) => entry.existing.id)).toEqual([10]);
        expect(diff.delist).toEqual([]);
    });

    test("an unchanged existing listing produces no change", () => {
        const diff = diffMarkets(
            [existing({ id: 10, cryptocurrencyId: 1 })],
            [desired({ cryptocurrencyId: 1 })],
        );

        expect(diff.matched).toHaveLength(1);
        expect(diff.matched[0]?.tradeEnabled).toBeUndefined();
        expect(diff.matched[0]?.symbolDrift).toBeUndefined();
    });

    test("a suspension disables trading", () => {
        const diff = diffMarkets(
            [existing({ id: 10, cryptocurrencyId: 1, tradeEnabled: true })],
            [desired({ cryptocurrencyId: 1, tradeEnabled: false })],
        );

        expect(diff.create).toEqual([]);
        expect(diff.delist).toEqual([]);
        expect(diff.matched[0]?.tradeEnabled).toBe(false);
    });

    test("a disabled market is never re-enabled by an import", () => {
        // Disabled by hand (or by an old suspension): the exchange trading it
        // again must not flip it back on.
        const diff = diffMarkets(
            [existing({ id: 11, cryptocurrencyId: 2, tradeEnabled: false })],
            [desired({ cryptocurrencyId: 2, tradeEnabled: true })],
        );

        expect(diff.matched[0]?.tradeEnabled).toBeUndefined();
        expect(diff.matched[0]?.keptDisabled).toBe(true);
    });

    test("a ticker rename is reported, not applied", () => {
        const diff = diffMarkets(
            [
                existing({
                    id: 10,
                    cryptocurrencyId: 1,
                    exchangeSymbol: "MATIC",
                }),
            ],
            [desired({ cryptocurrencyId: 1, exchangeSymbol: "POL" })],
        );

        expect(diff.matched[0]?.symbolDrift).toBe("POL");
        expect(diff.matched[0]?.tradeEnabled).toBeUndefined();
    });

    test("delists listings the exchange no longer has", () => {
        const gone = existing({
            id: 11,
            cryptocurrencyId: 2,
            tradeEnabled: false,
        });

        const diff = diffMarkets(
            [existing({ id: 10, cryptocurrencyId: 1 }), gone],
            [desired({ cryptocurrencyId: 1 })],
        );

        expect(diff.delist).toEqual([gone]);
    });

    test("a listing mapped to a real chain is retired, not deleted", () => {
        // Deleting it would cascade its chain links away, and a relist would
        // come back on the UNMPD placeholder.
        const mapped = existing({ id: 11, cryptocurrencyId: 2 });
        const placeholderOnly = existing({ id: 12, cryptocurrencyId: 3 });

        const diff = diffMarkets(
            [
                existing({ id: 10, cryptocurrencyId: 1 }),
                mapped,
                placeholderOnly,
            ],
            [desired({ cryptocurrencyId: 1 })],
            new Set([11]),
        );

        expect(diff.retire).toEqual([mapped]);
        expect(diff.delist).toEqual([placeholderOnly]);
    });

    test("a relisted mapped market matches again instead of being created", () => {
        const kept = existing({
            id: 11,
            cryptocurrencyId: 2,
            tradeEnabled: false,
        });

        const diff = diffMarkets(
            [kept],
            [desired({ cryptocurrencyId: 2, tradeEnabled: true })],
            new Set([11]),
        );

        // No new market, so no UNMPD link; and it stays disabled.
        expect(diff.create).toEqual([]);
        expect(diff.matched[0]?.existing).toEqual(kept);
        expect(diff.matched[0]?.tradeEnabled).toBeUndefined();
    });

    test("a disabled listing still on the exchange is not delisted", () => {
        const diff = diffMarkets(
            [existing({ id: 10, cryptocurrencyId: 1, tradeEnabled: false })],
            [desired({ cryptocurrencyId: 1, tradeEnabled: false })],
        );

        expect(diff.delist).toEqual([]);
        expect(diff.create).toEqual([]);
    });

    test("a mapped listing on a live-verified venue is delisted, not retired", () => {
        // The exchange's own API confirmed the pair is gone, so the chain
        // mapping is stale and the assignment is deleted like an unmapped one.
        const markets = [
            existing({ id: 10, cryptocurrencyId: 1 }),
            existing({ id: 11, exchangeId: 2, cryptocurrencyId: 2 }),
            existing({ id: 12, exchangeId: 3, cryptocurrencyId: 3 }),
        ];

        const retire = retireMappedMarketIds(
            markets,
            new Set([11, 12]),
            new Set([2]),
        );

        expect([...retire]).toEqual([12]);
    });

    test("keys by exchange and coin, and ignores duplicate snapshot rows", () => {
        const diff = diffMarkets(
            [existing({ id: 10, exchangeId: 1, cryptocurrencyId: 1 })],
            [
                desired({ exchangeId: 2, cryptocurrencyId: 1 }),
                desired({ exchangeId: 2, cryptocurrencyId: 1 }),
            ],
        );

        expect(diff.create).toEqual([
            desired({ exchangeId: 2, cryptocurrencyId: 1 }),
        ]);
        expect(diff.delist.map((row) => row.id)).toEqual([10]);
    });
});
