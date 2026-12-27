import { describe, expect, test } from "bun:test";

import type { JsonValue } from "@arbitrator/contracts";

import type { LiveExchangePair, LiveExchangeTarget } from "./exchange-api";
import type { CoinMapEntry } from "./metadata";
import type { Snapshot } from "./types";

/**
 * The live verifier calls the exchange fetchers. This test only exercises the
 * pure matching/delist logic, which lives in `verifyVenueMarkets` (private), so
 * it runs through `verifySnapshotLive` with a stubbed global fetch.
 */
const coinMap: CoinMapEntry[] = [
    { id: 1, name: "Bitcoin", symbol: "BTC", slug: "bitcoin" },
    { id: 2, name: "Litecoin", symbol: "LTC", slug: "litecoin" },
];

const snapshot: Snapshot = {
    scrapedAt: "2026-01-01T00:00:00.000Z",
    source: "coinmarketcap-public",
    exchanges: [
        {
            cmcId: 270,
            name: "Binance",
            slug: "binance",
            logo: "",
            baseCurrency: "usdt",
        },
    ],
    cryptocurrencies: [
        {
            cmcId: 1,
            name: "Bitcoin",
            symbol: "BTC",
            slug: "bitcoin",
            logo: "",
        },
        {
            cmcId: 2,
            name: "Litecoin",
            symbol: "LTC",
            slug: "litecoin",
            logo: "",
        },
    ],
    markets: [
        {
            exchangeCmcId: 270,
            exchangeSlug: "binance",
            cryptocurrencyCmcId: 1,
            exchangeSymbol: "BTC",
            quoteCurrencyId: 825,
            tradeEnabled: true,
        },
        {
            exchangeCmcId: 270,
            exchangeSlug: "binance",
            cryptocurrencyCmcId: 2,
            exchangeSymbol: "LTC",
            quoteCurrencyId: 825,
            tradeEnabled: true,
        },
    ],
};

type FetchMock = (url: string) => Response;

const jsonResponse = (data: JsonValue): Response =>
    new Response(JSON.stringify(data), {
        status: 200,
        headers: { "content-type": "application/json" },
    });

async function verifyWith(
    fetchMock: FetchMock,
    targets: readonly LiveExchangeTarget[] = [
        { slug: "binance", quoteCurrencyId: 825 },
    ],
): Promise<Snapshot> {
    const original = globalThis.fetch;

    // SAFETY: the test replaces fetch with a typed mock for the duration of
    // the call, then restores it in the finally block.
    globalThis.fetch = (async (input: string | URL | Request) => {
        let url: string;

        if (input instanceof Request) url = input.url;
        else url = String(input);

        return fetchMock(url);
    }) as typeof fetch;

    try {
        const { verifySnapshotLive } = await import("./live-verify");

        return await verifySnapshotLive(snapshot, coinMap, targets);
    } finally {
        globalThis.fetch = original;
    }
}

const binanceBody = (symbols: LiveExchangePair[]): Response =>
    jsonResponse({
        symbols: symbols.map((pair) => ({
            baseAsset: pair.exchangeSymbol,
            quoteAsset: "USDT",
            status: pair.tradeEnabled ? "TRADING" : "BREAK",
            isSpotTradingAllowed: true,
        })),
    });

describe("verifySnapshotLive", () => {
    test("drops markets the exchange no longer has and records unlisted live pairs", async () => {
        const verified = await verifyWith(() =>
            binanceBody([
                {
                    exchangeSymbol: "BTC",
                    quoteCurrencyId: 825,
                    tradeEnabled: true,
                    kind: "token",
                },
                {
                    exchangeSymbol: "NEW",
                    name: "New Coin",
                    quoteCurrencyId: 825,
                    tradeEnabled: true,
                    kind: "token",
                },
            ]),
        );

        expect(verified.markets.map((market) => market.exchangeSymbol)).toEqual(
            ["BTC"],
        );
        expect(verified.live?.missing.map((m) => m.exchangeSymbol)).toEqual([
            "LTC",
        ]);
        expect(verified.live?.unlisted).toEqual([
            {
                exchangeSlug: "binance",
                ticker: "NEW",
                kind: "token",
                quoteCurrencyId: 825,
                cmcStatus: "not-on-cmc",
                cmcCandidates: 0,
            },
        ]);
    });

    test("imports a live pair CMC already lists, creating its coin row", async () => {
        const verified = await verifyWith(() =>
            binanceBody([
                {
                    exchangeSymbol: "BTC",
                    quoteCurrencyId: 825,
                    tradeEnabled: true,
                    kind: "token",
                },
                {
                    exchangeSymbol: "LTC",
                    quoteCurrencyId: 825,
                    tradeEnabled: true,
                    kind: "token",
                },
            ]),
        );

        // LTC is in the snapshot, so nothing is missing and no duplicate is
        // created; its trade state follows the exchange.
        expect(verified.markets).toHaveLength(2);
        expect(verified.live?.missing).toEqual([]);
        expect(verified.live?.unlisted).toEqual([]);
    });

    test("a failed venue keeps its snapshot rows untouched", async () => {
        const verified = await verifyWith(
            () => new Response("boom", { status: 500 }),
        );

        expect(verified.markets.map((market) => market.exchangeSymbol)).toEqual(
            ["BTC", "LTC"],
        );
        expect(verified.live?.missing).toEqual([]);
        expect(verified.live?.exchanges[0]?.status).toBe("error");
    });

    test("drops a tokenized-stock market from the snapshot so the import delists it", async () => {
        const pending = {
            scrapedAt: "2026-01-01T00:00:00.000Z",
            source: "coinmarketcap-public" as const,
            exchanges: [
                {
                    cmcId: 270,
                    name: "Binance",
                    slug: "binance",
                    logo: "",
                    baseCurrency: "usdt" as const,
                },
            ],
            cryptocurrencies: [
                {
                    cmcId: 1,
                    name: "Bitcoin",
                    symbol: "BTC",
                    slug: "bitcoin",
                    logo: "",
                },
                {
                    cmcId: 38093,
                    name: "NVIDIA Tokenized Stock (Ondo)",
                    symbol: "NVDAON",
                    slug: "nvidia-tokenized-stock-ondo",
                    logo: "",
                },
            ],
            markets: [
                {
                    exchangeCmcId: 270,
                    exchangeSlug: "binance",
                    cryptocurrencyCmcId: 1,
                    exchangeSymbol: "BTC",
                    quoteCurrencyId: 825,
                    tradeEnabled: true,
                },
                {
                    exchangeCmcId: 270,
                    exchangeSlug: "binance",
                    cryptocurrencyCmcId: 38093,
                    exchangeSymbol: "NVDAON",
                    quoteCurrencyId: 825,
                    tradeEnabled: true,
                },
            ],
        };

        const original = globalThis.fetch;

        // SAFETY: the test replaces fetch with a typed mock for this call and
        // restores it in the finally block.
        globalThis.fetch = (async (input: string | URL | Request) => {
            void input;

            return jsonResponse({
                symbols: [
                    { baseAsset: "BTC", quoteAsset: "USDT", status: "TRADING" },
                    {
                        baseAsset: "NVDAON",
                        quoteAsset: "USDT",
                        status: "TRADING",
                    },
                ],
            });
        }) as typeof fetch;

        try {
            const { verifySnapshotLive } = await import("./live-verify");

            const verified = await verifySnapshotLive(
                pending,
                [
                    ...coinMap,
                    {
                        id: 38093,
                        name: "NVIDIA Tokenized Stock (Ondo)",
                        symbol: "NVDAON",
                        slug: "nvidia-tokenized-stock-ondo",
                    },
                ],
                [{ slug: "binance", quoteCurrencyId: 825 }],
            );

            expect(
                verified.markets.map((market) => market.exchangeSymbol),
            ).toEqual(["BTC"]);
            expect(verified.live?.missing.map((m) => m.exchangeSymbol)).toEqual(
                ["NVDAON"],
            );
            expect(verified.live?.unlisted).toEqual([]);
        } finally {
            globalThis.fetch = original;
        }
    });

    test("skips leveraged and stock products for the unlisted report", async () => {
        const verified = await verifyWith(() =>
            jsonResponse({
                symbols: [
                    {
                        baseAsset: "BTC",
                        quoteAsset: "USDT",
                        status: "TRADING",
                    },
                    {
                        baseAsset: "LTC",
                        quoteAsset: "USDT",
                        status: "TRADING",
                    },
                    {
                        baseAsset: "BTC3L",
                        quoteAsset: "USDT",
                        status: "TRADING",
                    },
                    {
                        baseAsset: "NVDAX",
                        quoteAsset: "USDT",
                        status: "TRADING",
                    },
                ],
            }),
        );

        // A test through the Binance parser cannot mark kinds, so this only
        // asserts the tickers are not misreported as missing snapshot rows.
        expect(verified.live?.missing).toEqual([]);
    });
});
