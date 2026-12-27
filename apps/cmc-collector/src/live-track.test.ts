import { describe, expect, test } from "bun:test";

import type { LiveExchangePair } from "./exchange-api";
import {
    diffLiveAgainstLister,
    type ListerIndex,
    type LiveScanSnapshot,
    mergeTrackerEntries,
    resolveLivePairs,
    updateNewListingsTracker,
} from "./live-track";
import type { CoinMapEntry } from "./metadata";

const coinMap: CoinMapEntry[] = [
    { id: 1, name: "Bitcoin", symbol: "BTC", slug: "bitcoin" },
    { id: 74, name: "Dogecoin", symbol: "DOGE", slug: "dogecoin" },
    { id: 21159, name: "Ondo", symbol: "ONDO", slug: "ondo-finance" },
    {
        id: 38093,
        name: "NVIDIA Tokenized Stock (Ondo)",
        symbol: "NVDAON",
        slug: "nvidia-tokenized-stock-ondo",
    },
];

const pair = (
    exchangeSymbol: string,
    overrides: Partial<LiveExchangePair> = {},
): LiveExchangePair => ({
    exchangeSymbol,
    quoteCurrencyId: 825,
    tradeEnabled: true,
    kind: "token",
    ...overrides,
});

const scan = (slug: string, pairs: LiveExchangePair[]): LiveScanSnapshot => ({
    scannedAt: "2026-01-01T00:00:00.000Z",
    exchanges: [
        {
            slug,
            quoteCurrencyId: 825,
            scannedAt: "2026-01-01T00:00:00.000Z",
            status: "ok",
            pairs: resolveLivePairs(pairs, coinMap),
        },
    ],
});

const lister = (
    markets: Array<{
        id: number;
        exchangeId?: number;
        cryptocurrencyId: number;
        exchangeSymbol: string;
    }>,
): ListerIndex => ({
    exchangeIdBySlug: new Map([
        ["binance", 1],
        ["kucoin", 2],
    ]),
    markets: markets.map((market) => ({
        exchangeId: 1,
        tradeEnabled: true,
        ...market,
    })),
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
});

describe("resolveLivePairs", () => {
    test("keeps the regular Ondo coin but classifies tokenized stocks as stock", () => {
        const resolved = resolveLivePairs(
            [pair("ONDO"), pair("NVDAON")],
            coinMap,
        );

        expect(resolved[0]).toMatchObject({
            exchangeSymbol: "ONDO",
            kind: "token",
            cmcStatus: "on-cmc",
            cmc: { id: 21159 },
        });
        expect(resolved[1]).toMatchObject({
            exchangeSymbol: "NVDAON",
            kind: "stock",
            cmcStatus: "on-cmc",
        });
    });

    test("a venue name carrying an xStock marker is classified as stock", () => {
        const resolved = resolveLivePairs(
            [pair("METAX", { name: "Meta xStock" })],
            coinMap,
        );

        expect(resolved[0]?.kind).toBe("stock");
    });

    test("marks on-cmc, ambiguous and not-on-cmc tickers", () => {
        const resolved = resolveLivePairs(
            [pair("BTC"), pair("DOGE"), pair("NEW"), pair("DUP")],
            [
                ...coinMap,
                { id: 9, name: "Dup A", symbol: "DUP", slug: "dup-a" },
                { id: 8, name: "Dup B", symbol: "DUP", slug: "dup-b" },
            ],
        );

        expect(
            resolved.map((item) => [
                item.exchangeSymbol,
                item.cmcStatus,
                item.cmcCandidates,
                item.cmc?.id,
            ]),
        ).toEqual([
            ["BTC", "on-cmc", 1, 1],
            ["DOGE", "on-cmc", 1, 74],
            ["NEW", "not-on-cmc", 0, undefined],
            ["DUP", "ambiguous", 2, undefined],
        ]);
    });
});

describe("diffLiveAgainstLister", () => {
    test("finds missing markets and new listings per exchange", () => {
        const live = scan("binance", [pair("BTC"), pair("NEW")]);

        const diff = diffLiveAgainstLister(
            live,
            lister([
                { id: 1, cryptocurrencyId: 10, exchangeSymbol: "BTC" },
                { id: 2, cryptocurrencyId: 11, exchangeSymbol: "DOGE" },
            ]),
        );

        expect(
            diff.exchanges[0]?.missing.map((item) => item.market.id),
        ).toEqual([2]);
        expect(
            diff.exchanges[0]?.newListings.map((p) => p.exchangeSymbol),
        ).toEqual(["NEW"]);
    });

    test("matches a market through the coin symbol when the ticker differs", () => {
        // The venue ticker `NEIRO` maps to the coin `DOGE` here only to keep
        // the fixture small: lister stores `NEIROCTO` while the coin symbol
        // (and the live ticker) is `NEIRO`.
        const live = scan("binance", [pair("NEIRO")]);

        const index: ListerIndex = {
            exchangeIdBySlug: new Map([["binance", 1]]),
            markets: [
                {
                    id: 1,
                    exchangeId: 1,
                    cryptocurrencyId: 11,
                    exchangeSymbol: "NEIROCTO",
                    tradeEnabled: true,
                },
            ],
            coins: [
                {
                    id: 11,
                    cmcId: 74,
                    symbol: "NEIRO",
                    name: "Neiro",
                    slug: "neiro",
                },
            ],
        };

        const diff = diffLiveAgainstLister(live, index);

        expect(diff.missing).toEqual([]);
        expect(diff.exchanges[0]?.newListings).toEqual([]);
    });

    test("a tokenized-stock CMC coin is not reported as a new listing", () => {
        const live = scan("binance", [pair("BTC"), pair("NVDAON")]);

        const diff = diffLiveAgainstLister(
            live,
            lister([{ id: 1, cryptocurrencyId: 10, exchangeSymbol: "BTC" }]),
        );

        expect(diff.exchanges[0]?.newListings).toEqual([]);
    });

    test("ignores stock and leveraged products for new listings", () => {
        const live = scan("binance", [
            pair("BTC"),
            pair("NVDAX", { kind: "stock" }),
            pair("BTC3L", { kind: "leveraged" }),
        ]);

        const diff = diffLiveAgainstLister(
            live,
            lister([{ id: 1, cryptocurrencyId: 10, exchangeSymbol: "BTC" }]),
        );

        expect(diff.exchanges[0]?.newListings).toEqual([]);
    });

    test("a failed venue is skipped instead of delisting its rows", () => {
        const live: LiveScanSnapshot = {
            scannedAt: "2026-01-01T00:00:00.000Z",
            exchanges: [
                {
                    slug: "binance",
                    quoteCurrencyId: 825,
                    scannedAt: "2026-01-01T00:00:00.000Z",
                    status: "error",
                    message: "HTTP 500",
                    pairs: [],
                },
            ],
        };

        const diff = diffLiveAgainstLister(
            live,
            lister([{ id: 1, cryptocurrencyId: 10, exchangeSymbol: "BTC" }]),
        );

        expect(diff.exchanges).toEqual([]);
        expect(diff.missing).toEqual([]);
    });
});

describe("updateNewListingsTracker", () => {
    const now = new Date("2026-01-02T00:00:00.000Z");

    test("tracks an unlisted new listing across scans", () => {
        const live = scan("binance", [pair("BTC"), pair("NEW")]);

        const index = lister([
            { id: 1, cryptocurrencyId: 10, exchangeSymbol: "BTC" },
        ]);

        const diff = diffLiveAgainstLister(live, index);

        const first = updateNewListingsTracker(
            undefined,
            live,
            diff,
            index,
            now,
        );

        expect(first.pending).toHaveLength(1);
        expect(first.pending[0]).toMatchObject({
            exchangeSlug: "binance",
            ticker: "NEW",
            cmcStatus: "not-on-cmc",
            assigned: false,
            firstSeenAt: now.toISOString(),
        });
        expect(first.assignedNow).toEqual([]);

        const later = new Date("2026-01-03T00:00:00.000Z");

        const second = updateNewListingsTracker(
            first.tracker,
            live,
            diff,
            index,
            later,
        );

        expect(second.pending[0]?.firstSeenAt).toBe(now.toISOString());
        expect(second.pending[0]?.lastSeenAt).toBe(later.toISOString());
    });

    test("flags an entry assigned once lister adds the market", () => {
        const live = scan("binance", [pair("BTC"), pair("DOGE")]);

        const before = lister([
            { id: 1, cryptocurrencyId: 10, exchangeSymbol: "BTC" },
        ]);

        const first = updateNewListingsTracker(
            undefined,
            live,
            diffLiveAgainstLister(live, before),
            before,
            now,
        );

        expect(first.pending.map((entry) => entry.ticker)).toEqual(["DOGE"]);

        const after = lister([
            { id: 1, cryptocurrencyId: 10, exchangeSymbol: "BTC" },
            { id: 2, cryptocurrencyId: 11, exchangeSymbol: "DOGE" },
        ]);

        const second = updateNewListingsTracker(
            first.tracker,
            live,
            diffLiveAgainstLister(live, after),
            after,
            now,
        );

        expect(second.pending).toEqual([]);
        expect(second.assignedNow.map((entry) => entry.ticker)).toEqual([
            "DOGE",
        ]);
        expect(second.tracker.entries[0]).toMatchObject({
            ticker: "DOGE",
            assigned: true,
            marketId: 2,
        });
    });

    test("drops an entry that is no longer live on the exchange", () => {
        const withNew = scan("binance", [pair("BTC"), pair("NEW")]);

        const index = lister([
            { id: 1, cryptocurrencyId: 10, exchangeSymbol: "BTC" },
        ]);

        const first = updateNewListingsTracker(
            undefined,
            withNew,
            diffLiveAgainstLister(withNew, index),
            index,
            now,
        );

        const withoutNew = scan("binance", [pair("BTC")]);

        const second = updateNewListingsTracker(
            first.tracker,
            withoutNew,
            diffLiveAgainstLister(withoutNew, index),
            index,
            now,
        );

        expect(second.pending).toEqual([]);
        expect(second.tracker.entries).toEqual([]);
    });
});

describe("mergeTrackerEntries", () => {
    test("keeps first-seen dates and adds new entries", () => {
        const now = new Date("2026-01-05T00:00:00.000Z");

        const previous = {
            updatedAt: "2026-01-01T00:00:00.000Z",
            entries: [
                {
                    exchangeSlug: "binance",
                    ticker: "NEW",
                    kind: "token" as const,
                    quoteCurrencyId: 825,
                    firstSeenAt: "2026-01-01T00:00:00.000Z",
                    lastSeenAt: "2026-01-01T00:00:00.000Z",
                    cmcStatus: "not-on-cmc" as const,
                    cmcCandidates: 0,
                    assigned: false,
                },
            ],
        };

        const merged = mergeTrackerEntries(
            previous,
            [
                {
                    exchangeSlug: "binance",
                    ticker: "NEW",
                    kind: "token",
                    quoteCurrencyId: 825,
                    firstSeenAt: now.toISOString(),
                    lastSeenAt: now.toISOString(),
                    cmcStatus: "on-cmc",
                    cmcCandidates: 1,
                    assigned: false,
                },
                {
                    exchangeSlug: "kucoin",
                    ticker: "OTHER",
                    kind: "token",
                    quoteCurrencyId: 825,
                    firstSeenAt: now.toISOString(),
                    lastSeenAt: now.toISOString(),
                    cmcStatus: "not-on-cmc",
                    cmcCandidates: 0,
                    assigned: false,
                },
            ],
            now,
        );

        expect(merged.entries).toHaveLength(2);

        const binance = merged.entries.find((entry) => entry.ticker === "NEW");

        expect(binance?.firstSeenAt).toBe("2026-01-01T00:00:00.000Z");
        expect(binance?.lastSeenAt).toBe(now.toISOString());
        expect(binance?.cmcStatus).toBe("on-cmc");
    });
});
