import { describe, expect, test } from "bun:test";

import {
    bestPrices,
    type OpportunityLeg,
    type StoredBook,
} from "@arbitrator/contracts";

import { LiveCoins } from "./live-coins";
import { OpenGaps } from "./open-gaps";
import { restoreGaps, search, type SearchInput } from "./search";

const leg = (
    cmcId: number,
    buyExchangeId: number,
    sellExchangeId: number,
): OpportunityLeg => ({
    cmcId,
    buyExchangeId,
    sellExchangeId,
    buyExchangeSymbol: "A",
    sellExchangeSymbol: "B",
});

/** Exchange 1 is in USDT at 10,000 Rupiah, 2 and 3 are in Rupiah. */
const BOOKS = new Map<string, StoredBook>([
    // Coin 7: buy at 1 USDT (10,000), sell at 10,500 or 10,200.
    ["1:7", { at: 50, asks: [[1, 100]], bids: [[0.99, 100]] }],
    ["2:7", { at: 40, asks: [[10_600, 9]], bids: [[10_500, 60]] }],
    ["3:7", { at: 60, asks: [[10_600, 9]], bids: [[10_200, 500]] }],
    // Coin 8: nobody buys on 2.
    ["1:8", { at: 50, asks: [[1, 100]], bids: [] }],
    ["2:8", { at: 50, asks: [[9000, 5]], bids: [] }],
]);

function setup(overrides: Partial<SearchInput> = {}) {
    const loaded: string[][] = [];
    const live = new LiveCoins();
    live.update(
        ["a", "b", "c"].map((exchangeSlug) => ({
            exchangeSlug,
            books: [7, 8].map((cmcId) => ({ cmcId, at: 50 })),
        })),
        new Map([
            ["a", 1],
            ["b", 2],
            ["c", 3],
        ]),
        1000,
    );

    const input: SearchInput = {
        legs: [leg(7, 1, 2), leg(7, 1, 3), leg(7, 2, 1), leg(8, 1, 2)],
        prices: new Map(
            [...BOOKS].map(([field, book]) => [field, bestPrices(book)]),
        ),
        rateOf: (exchangeId) => (exchangeId === 1 ? 10_000 : 1),
        live,
        gaps: new OpenGaps(),
        minSize: 0,
        async loadBooks(fields) {
            loaded.push(fields);

            return new Map(
                fields.flatMap((field) => {
                    const book = BOOKS.get(field);

                    return book ? [[field, book]] : [];
                }),
            );
        },
        now: 1000,
        ...overrides,
    };

    return { input, loaded };
}

describe("search", () => {
    test("finds the trades that earn something, best profit first", async () => {
        const { input, loaded } = setup();
        const { signals, candidates } = await search(input);

        expect(candidates).toBe(2);
        // Each book is loaded once, and only those of routes with a gap.
        expect(loaded).toEqual([["1:7", "2:7", "3:7"]]);
        expect(signals).toMatchObject([
            {
                sellExchangeId: 2,
                bestSize: 600_000,
                bestProfit: 30_000,
                buyPrice: 10_000,
                sellPrice: 10_500,
                limitedBy: "depth",
                trades: [
                    { profit: 25_000, buyPrice: 10_000, sellPrice: 10_500 },
                    null,
                    null,
                    null,
                    null,
                    null,
                ],
                openedAt: 1000,
                bookAt: 40,
            },
            {
                sellExchangeId: 3,
                bestSize: 1_000_000,
                bestProfit: 20_000,
                trades: [
                    { profit: 10_000 },
                    { profit: 20_000 },
                    null,
                    null,
                    null,
                    null,
                ],
                bookAt: 50,
            },
        ]);
    });

    test("leaves out routes that cannot fill the smallest trade", async () => {
        // Only 600,000 can be sold on exchange 2, but a million on 3.
        const { input } = setup({ minSize: 800_000 });
        const { signals } = await search(input);

        expect(signals.map((signal) => signal.sellExchangeId)).toEqual([3]);
    });

    test("skips coins whose connection is down or whose rate is unknown", async () => {
        const down = setup({ live: new LiveCoins() });
        expect((await search(down.input)).signals).toEqual([]);

        const noRate = setup({
            rateOf: (exchangeId) => (exchangeId === 1 ? undefined : 1),
        });

        expect((await search(noRate.input)).signals).toEqual([]);
    });

    test("skips a book that is older than the one the sender published", async () => {
        const HOUR = 3_600_000;
        const live = new LiveCoins();
        live.update(
            [
                { exchangeSlug: "a", books: [{ cmcId: 7, at: HOUR }] },
                { exchangeSlug: "b", books: [{ cmcId: 7, at: HOUR }] },
                { exchangeSlug: "c", books: [{ cmcId: 7, at: HOUR }] },
            ],
            new Map([
                ["a", 1],
                ["b", 2],
                ["c", 3],
            ]),
            HOUR,
        );
        const { input } = setup({ live, now: HOUR });
        const prices = new Map(input.prices);

        // Every stored book is from an hour ago.
        expect((await search(input)).signals).toEqual([]);

        // Only the new books of exchange 1 and 3 have arrived.
        prices.set("1:7", { at: HOUR, ask: 1, bid: 0.99 });
        prices.set("3:7", { at: HOUR, ask: 10_600, bid: 10_200 });
        const { signals } = await search({ ...input, prices });
        expect(signals.map((signal) => signal.sellExchangeId)).toEqual([3]);
    });

    test("a book that moved since its best price is judged as it is now", async () => {
        const { input } = setup({
            async loadBooks() {
                return new Map([
                    ["1:7", { at: 70, asks: [[1.2, 100]], bids: [] }],
                    ["2:7", BOOKS.get("2:7")!],
                ]);
            },
        });

        expect(await search(input)).toEqual({ signals: [], candidates: 2 });
    });

    test("a gap keeps its opening time, across a restart too", async () => {
        const { input } = setup();
        const first = await search(input);
        const later = await search({ ...input, now: 3000 });
        expect(later.signals[0]?.openedAt).toBe(1000);

        const gaps = new OpenGaps();
        restoreGaps(gaps, first.signals, 4000);
        const resumed = await search({ ...input, gaps, now: 5000 });
        expect(resumed.signals[0]?.openedAt).toBe(1000);
    });
});
