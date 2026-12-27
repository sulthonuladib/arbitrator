import { describe, expect, test } from "bun:test";

import { MOBEE_EXCHANGE_CMC_ID, QuoteCurrency } from "./config";
import type { CoinMapEntry } from "./metadata";
import {
    buildMobeeReport,
    buildMobeeSnapshot,
    normalizeMobeeCoins,
    resolveMobeeCoins,
    type MobeeDbCoin,
    type MobeeSummaryCoin,
} from "./mobee";

// Trimmed from live `v1/market/summary` and `coin-stats` (2026-12-01).
const SUMMARY: MobeeSummaryCoin[] = [
    {
        exchange_ticker: "BTC",
        coin_name: "Bitcoin",
        market_summary: [{ pair_ticker: "IDR" }, { pair_ticker: "USDT" }],
    },
    {
        exchange_ticker: "SUI",
        coin_name: "Sui",
        market_summary: [{ pair_ticker: "IDR" }],
    },
    {
        exchange_ticker: "RENEW",
        coin_name: "RENEW Token",
        market_summary: [{ pair_ticker: "IDR" }, { pair_ticker: "USDT" }],
    },
    {
        exchange_ticker: "LSK",
        coin_name: "Lisk",
        market_summary: [{ pair_ticker: "USDT" }],
    },
    {
        exchange_ticker: "MGO",
        coin_name: "MGO",
        market_summary: [{ pair_ticker: "IDR" }],
    },
];

const STATS = {
    btc: {
        exchange_ticker: "BTC",
        data_source: "CoinMarketCap",
        coin_name: "Bitcoin",
        symbol: "BTC",
        slug: "bitcoin",
        image: "https://assets.mobee.com/coin-icon-3d/btc.png",
    },
    sui: {
        exchange_ticker: "SUI",
        data_source: "CoinMarketCap",
        coin_name: "Sui",
        symbol: "SUI",
        slug: "sui",
        image: "https://assets.mobee.com/coin-icon-3d/sui.png",
    },
    renew: {
        exchange_ticker: "RENEW",
        data_source: "Internal",
        coin_name: "RENEW",
        symbol: "RENEW",
        slug: "RENEW/USDT",
        image: "https://assets.mobee.com/coin-icon-3d/renew.png",
    },
    mgo: {
        exchange_ticker: "MGO",
        data_source: "Internal",
        symbol: "MGO",
        slug: "MGO/IDR",
    },
};

const COIN_MAP = new Map<string, CoinMapEntry>([
    ["bitcoin", { id: 1, name: "Bitcoin", symbol: "BTC", slug: "bitcoin" }],
    ["sui", { id: 20947, name: "Sui", symbol: "SUI", slug: "sui" }],
]);

const DB: MobeeDbCoin[] = [
    { cmcId: 1, symbol: "BTC", name: "Bitcoin", slug: "bitcoin" },
    { cmcId: 500, symbol: "MGO", name: "Mango", slug: "mango" },
    { cmcId: 501, symbol: "MGO", name: "MGO Token", slug: "mgo-token" },
];

describe("mobee normalize", () => {
    test("keeps IDR pairs only and carries CMC slugs", () => {
        const { coins, skipped } = normalizeMobeeCoins(SUMMARY, STATS);
        expect(coins.map((coin) => coin.symbol)).toEqual([
            "BTC",
            "MGO",
            "RENEW",
            "SUI",
        ]);
        expect(skipped).toEqual([
            { symbol: "LSK", reason: "no IDR pair (USDT)" },
        ]);
        expect(coins.find((coin) => coin.symbol === "SUI")?.cmcSlug).toBe(
            "sui",
        );
        // Internal rows carry a pair name in `slug`, never a CMC slug.
        expect(
            coins.find((coin) => coin.symbol === "RENEW")?.cmcSlug,
        ).toBeUndefined();
    });
});

describe("mobee trade state", () => {
    test("CurrencySettings tradeEnabled follows into the snapshot", () => {
        const tradeEnabledByTicker = new Map([
            ["BTC", true],
            ["MGO", true],
            ["RENEW", true],
            ["SUI", false],
        ]);

        const normalized = normalizeMobeeCoins(
            SUMMARY,
            STATS,
            tradeEnabledByTicker,
        );

        const resolution = resolveMobeeCoins(
            normalized.coins,
            COIN_MAP,
            DB,
            new Map(),
            new Set(),
        );

        const snapshot = buildMobeeSnapshot(resolution);

        const bySymbol = new Map(
            snapshot.markets.map((market) => [
                market.exchangeSymbol,
                market.tradeEnabled,
            ]),
        );

        expect(bySymbol.get("BTC")).toBe(true);
        expect(bySymbol.get("SUI")).toBe(false);
    });

    test("a ticker missing from CurrencySettings defaults to enabled", () => {
        const { coins } = normalizeMobeeCoins(SUMMARY, STATS, new Map());

        expect(coins.every((coin) => coin.tradeEnabled)).toBe(true);
    });
});

describe("mobee resolve", () => {
    const { coins } = normalizeMobeeCoins(SUMMARY, STATS);

    const resolution = resolveMobeeCoins(
        coins,
        COIN_MAP,
        DB,
        // Fixture-only rules, independent of the production lists.
        new Map(),
        new Set(),
    );

    const bySymbol = new Map(
        resolution.resolved.map((item) => [item.coin.symbol, item]),
    );

    test("CMC slug wins, even when Mobee's ticker differs from CMC's", () => {
        expect(bySymbol.get("BTC")).toMatchObject({ cmcId: 1, source: "cmc" });
        expect(bySymbol.get("BTC")?.dbCoin?.cmcId).toBe(1);
        expect(bySymbol.get("SUI")).toMatchObject({
            cmcId: 20947,
            source: "cmc",
        });
    });

    test("no slug and no lister match gets a synthetic id", () => {
        const renew = bySymbol.get("RENEW");
        expect(renew?.source).toBe("synthetic");
        expect(renew?.cmcId).toBeGreaterThanOrEqual(1_999_000);
    });

    test("ambiguous ticker is a conflict, not a guess", () => {
        expect(bySymbol.has("MGO")).toBe(false);
        expect(resolution.conflicts).toEqual([
            { symbol: "MGO", candidates: [DB[1]!, DB[2]!] },
        ]);
    });

    test("alias resolves a conflict", () => {
        const aliased = resolveMobeeCoins(
            coins,
            COIN_MAP,
            DB,
            new Map([["MGO", 501]]),
        );

        expect(
            aliased.resolved.find((item) => item.coin.symbol === "MGO"),
        ).toMatchObject({ cmcId: 501, source: "alias" });
        expect(aliased.conflicts).toEqual([]);
    });

    test("a distinct ticker gets its own id instead of the lister coin", () => {
        const db: MobeeDbCoin[] = [
            {
                cmcId: 36935,
                symbol: "MGO",
                name: "Mango Network",
                slug: "mango-network",
            },
        ];

        const shared = resolveMobeeCoins(
            coins,
            COIN_MAP,
            db,
            new Map(),
            new Set(),
        );

        expect(
            shared.resolved.find((item) => item.coin.symbol === "MGO"),
        ).toMatchObject({ cmcId: 36935, source: "db" });

        const distinct = resolveMobeeCoins(
            coins,
            COIN_MAP,
            db,
            new Map(),
            new Set(["MGO"]),
        );

        const mgo = distinct.resolved.find(
            (item) => item.coin.symbol === "MGO",
        );

        expect(mgo?.source).toBe("synthetic");
        expect(mgo?.cmcId).not.toBe(36935);
        expect(mgo?.dbCoin).toBeUndefined();
    });

    test("two coins on one CMC id: the second is a conflict", () => {
        const twin = resolveMobeeCoins(
            [
                {
                    symbol: "BTC",
                    name: "Bitcoin",
                    logo: "",
                    cmcSlug: "bitcoin",
                    dataSource: "CoinMarketCap",
                    tradeEnabled: true,
                },
                {
                    symbol: "XBT",
                    name: "Bitcoin",
                    logo: "",
                    cmcSlug: "bitcoin",
                    dataSource: "CoinMarketCap",
                    tradeEnabled: true,
                },
            ],
            COIN_MAP,
            DB,
        );

        expect(twin.resolved.map((item) => item.coin.symbol)).toEqual(["BTC"]);
        expect(twin.conflicts.map((item) => item.symbol)).toEqual(["XBT"]);
    });

    test("snapshot uses Mobee's ticker and only creates unknown coins", () => {
        const snapshot = buildMobeeSnapshot(resolution);
        expect(snapshot.source).toBe("mobee-public");
        expect(snapshot.exchanges).toEqual([
            expect.objectContaining({
                cmcId: MOBEE_EXCHANGE_CMC_ID,
                slug: "mobee",
                baseCurrency: "idr",
                registeredOnCmc: false,
            }),
        ]);
        expect(
            snapshot.markets.map((market) => [
                market.exchangeSymbol,
                market.cryptocurrencyCmcId,
            ]),
        ).toEqual([
            ["BTC", 1],
            ["RENEW", bySymbol.get("RENEW")!.cmcId],
            ["SUI", 20947],
        ]);
        expect(
            snapshot.markets.every(
                (market) =>
                    market.quoteCurrencyId === QuoteCurrency.IDR &&
                    market.tradeEnabled,
            ),
        ).toBe(true);
        // BTC exists in lister; SUI comes from CMC metadata, RENEW from Mobee.
        expect(snapshot.cryptocurrencies).toEqual([
            {
                cmcId: bySymbol.get("RENEW")!.cmcId,
                name: "RENEW Token",
                symbol: "RENEW",
                slug: "renew",
                logo: "https://assets.mobee.com/coin-icon-3d/renew.png",
            },
            {
                cmcId: 20947,
                name: "Sui",
                symbol: "SUI",
                slug: "sui",
                logo: "https://s2.coinmarketcap.com/static/img/coins/64x64/20947.png",
            },
        ]);
    });

    test("report totals", () => {
        const report = buildMobeeReport(
            normalizeMobeeCoins(SUMMARY, STATS),
            resolution,
            new Date("2026-12-01T00:00:00Z"),
        );

        expect(report.totals).toEqual({
            idrCoins: 4,
            resolved: 3,
            fromCmc: 2,
            fromDb: 0,
            fromAlias: 0,
            synthetic: 1,
            conflicts: 1,
            skipped: 1,
        });
    });
});
