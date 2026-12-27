import { describe, expect, test } from "bun:test";

import type { NormalizedMarketPair } from "./market-pairs";
import { findUnlistedPairs } from "./unlisted-command";

const pair = (
    overrides: Partial<NormalizedMarketPair> & {
        baseCurrencyId: number;
        exchangeSymbol: string;
    },
): NormalizedMarketPair => ({
    category: "spot",
    quoteCurrencyId: 825,
    ...overrides,
});

const listerData = {
    exchanges: [
        { id: 1, slug: "binance" },
        { id: 2, slug: "mexc" },
    ],
    markets: [
        { exchangeId: 1, cryptocurrencyId: 10, exchangeSymbol: "BTC" },
        { exchangeId: 1, cryptocurrencyId: 11, exchangeSymbol: "DOGE" },
    ],
    coins: [
        { id: 10, cmcId: 1, symbol: "BTC", name: "Bitcoin", slug: "bitcoin" },
        {
            id: 11,
            cmcId: 74,
            symbol: "DOGE",
            name: "Dogecoin",
            slug: "dogecoin",
        },
    ],
};

describe("findUnlistedPairs", () => {
    test("reports CMC pairs that have no lister assignment on the venue", () => {
        const unlisted = findUnlistedPairs({
            exchangeSlug: "binance",
            pairs: [
                pair({ exchangeSymbol: "BTC", baseCurrencyId: 1 }),
                pair({
                    exchangeSymbol: "NEW",
                    baseCurrencyId: 999,
                    baseCurrencyName: "New Coin",
                    baseCurrencySlug: "new-coin",
                }),
            ],
            listerData,
        });

        expect(unlisted).toEqual([
            {
                exchangeSlug: "binance",
                ticker: "NEW",
                cmcId: 999,
                coinName: "New Coin",
                coinSlug: "new-coin",
            },
        ]);
    });

    test("matches by ticker when the CMC id differs", () => {
        const unlisted = findUnlistedPairs({
            exchangeSlug: "binance",
            pairs: [
                {
                    category: "spot",
                    quoteCurrencyId: 825,
                    exchangeSymbol: "DOGE",
                    baseCurrencyId: 999999,
                    baseCurrencyName: "Some Other Coin",
                    baseCurrencySlug: "some-other-coin",
                },
            ],
            listerData,
        });

        expect(unlisted).toEqual([]);
    });

    test("an exchange lister does not know reports its whole CMC list", () => {
        const unlisted = findUnlistedPairs({
            exchangeSlug: "mexc",
            pairs: [
                pair({ exchangeSymbol: "BTC", baseCurrencyId: 1 }),
                pair({ exchangeSymbol: "NEW", baseCurrencyId: 999 }),
            ],
            listerData,
        });

        expect(unlisted.map((item) => item.ticker)).toEqual(["BTC", "NEW"]);
    });

    test("excludes tokenized stocks/ETFs", () => {
        const unlisted = findUnlistedPairs({
            exchangeSlug: "binance",
            pairs: [
                pair({
                    exchangeSymbol: "NVDAON",
                    baseCurrencyId: 38093,
                    baseCurrencyName: "NVIDIA Tokenized Stock (Ondo)",
                    baseCurrencySlug: "nvidia-tokenized-stock-ondo",
                }),
                pair({
                    exchangeSymbol: "COINX",
                    baseCurrencyId: 36989,
                    baseCurrencyName: "Coinbase tokenized stock (xStock)",
                    baseCurrencySlug: "coinbase-tokenized-stock-xstock",
                }),
            ],
            listerData,
        });

        expect(unlisted).toEqual([]);
    });

    test("keeps the regular Ondo coin", () => {
        const unlisted = findUnlistedPairs({
            exchangeSlug: "binance",
            pairs: [
                pair({
                    exchangeSymbol: "ONDO",
                    baseCurrencyId: 21159,
                    baseCurrencyName: "Ondo",
                    baseCurrencySlug: "ondo-finance",
                }),
            ],
            listerData,
        });

        expect(unlisted.map((item) => item.ticker)).toEqual(["ONDO"]);
    });
});
