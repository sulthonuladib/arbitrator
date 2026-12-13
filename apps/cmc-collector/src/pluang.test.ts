import { describe, expect, test } from "bun:test";

import { PLUANG_EXCHANGE_CMC_ID, QuoteCurrency } from "./config";
import type { CoinMapEntry } from "./metadata";
import {
    buildPluangReport,
    buildPluangSnapshot,
    normalizePluangCoins,
    PLUANG_SYMBOL_ALIASES,
    type PluangCoinRaw,
    type PluangDbCoin,
    resolvePluangCoins,
} from "./pluang";

// Live rows from
// GET https://api-pluang.pluang.com/api/v4/asset/cryptocurrency/web/cryptoCurrencyInfo
// (2026-12-10), trimmed to the fields this collector reads.
const RAW: PluangCoinRaw[] = [
    {
        id: 10000,
        symbol: "BTC",
        name: "Bitcoin",
        shortName: "BTC-IDR",
        icon: "https://image-cdn.pluang.com/icons/light/cryptocurrency/asset-icons/btc_v1.svg",
        currencyCode: "IDR",
        exchangeSymbols: { okx: "BTC-USDT", coinmarket: "bitcoin" },
        enableProMode: true,
    },
    {
        id: 10215,
        symbol: "SUI",
        name: "Sui",
        shortName: "SUI-IDR",
        icon: "https://image-cdn.pluang.com/icons/light/cryptocurrency/asset-icons/sui_v1.svg",
        currencyCode: "IDR",
        // No `coinmarket`: three of the live rows carry no CMC slug at all.
        exchangeSymbols: { okx: "SUI-USDT" },
        enableProMode: true,
    },
    {
        id: 10214,
        symbol: "PEPE",
        name: "Pepe",
        shortName: "PEPE-IDR",
        icon: "https://image-cdn.pluang.com/icons/light/cryptocurrency/asset-icons/pepe_v1.svg",
        currencyCode: "IDR",
        exchangeSymbols: { okx: "PEPE-USDT" },
        enableProMode: true,
    },
    {
        id: 10771,
        symbol: "TUNA",
        name: "DefiTuna",
        shortName: "TUNA-IDR",
        icon: "https://image-cdn.pluang.com/icons/light/cryptocurrency/asset-icons/tuna_v1.svg",
        currencyCode: "IDR",
        // Stale CMC slug: not in the active coin map, so it falls through.
        exchangeSymbols: { coinmarket: "defituna" },
        enableProMode: false,
    },
    {
        id: 10005,
        symbol: "USDT",
        name: "Tether USDT",
        shortName: "USDT-IDR",
        currencyCode: "IDR",
        exchangeSymbols: { coinmarket: "tether" },
        // No live order book: Pluang's Pro book is off for this coin.
        enableProMode: false,
    },
    {
        id: 99999,
        symbol: "XAUUSD",
        name: "Gold",
        shortName: "XAU-USD",
        currencyCode: "USD",
        enableProMode: true,
    },
    // Duplicate ticker row (not present live, but the catalogue is unsorted).
    {
        id: 10001,
        symbol: "btc",
        name: "Bitcoin again",
        shortName: "BTC-IDR",
        currencyCode: "IDR",
        enableProMode: true,
    },
];

const COIN_MAP = new Map<string, CoinMapEntry>([
    ["bitcoin", { id: 1, name: "Bitcoin", symbol: "BTC", slug: "bitcoin" }],
    [
        "tether",
        { id: 825, name: "Tether USDt", symbol: "USDT", slug: "tether" },
    ],
]);

const DB: PluangDbCoin[] = [
    { cmcId: 1, symbol: "BTC", name: "Bitcoin", slug: "bitcoin" },
    { cmcId: 825, symbol: "USDT", name: "Tether USDt", slug: "tether" },
    { cmcId: 20947, symbol: "SUI", name: "Sui", slug: "sui" },
    { cmcId: 24478, symbol: "PEPE", name: "Pepe", slug: "pepe" },
    { cmcId: 31400, symbol: "PEPE", name: "Pepe Coin", slug: "pepe-coin" },
];

describe("pluang normalize", () => {
    test("keeps IDR markets, carries the CMC slug, flags the book", () => {
        const { coins, skipped } = normalizePluangCoins(RAW);

        expect(coins.map((coin) => coin.symbol)).toEqual([
            "BTC",
            "PEPE",
            "SUI",
            "TUNA",
            "USDT",
        ]);
        expect(coins.find((coin) => coin.symbol === "BTC")).toMatchObject({
            pluangId: 10000,
            cmcSlug: "bitcoin",
            hasOrderBook: true,
        });
        // No slug at all: the ticker/synthetic steps have to settle it.
        expect(coins.find((coin) => coin.symbol === "SUI")?.cmcSlug).toBe(
            undefined,
        );
        expect(coins.find((coin) => coin.symbol === "USDT")?.hasOrderBook).toBe(
            false,
        );
        expect(skipped).toEqual([
            { symbol: "XAUUSD", reason: "quote USD" },
            { symbol: "BTC", reason: "duplicate ticker" },
        ]);
    });
});

describe("pluang resolve", () => {
    const { coins } = normalizePluangCoins(RAW);
    const resolution = resolvePluangCoins(coins, COIN_MAP, DB);

    const bySymbol = new Map(
        resolution.resolved.map((item) => [item.coin.symbol, item]),
    );

    test("CMC slug from the catalogue wins", () => {
        expect(bySymbol.get("BTC")).toMatchObject({ cmcId: 1, source: "cmc" });
        expect(bySymbol.get("USDT")).toMatchObject({
            cmcId: 825,
            source: "cmc",
        });
    });

    test("the alias settles a ticker lister lists several times", () => {
        expect(PLUANG_SYMBOL_ALIASES.get("PEPE")).toBe(24478);
        expect(bySymbol.get("PEPE")).toMatchObject({
            cmcId: 24478,
            source: "alias",
        });
        expect(resolution.conflicts).toEqual([]);
    });

    test("without the alias the same ticker is a conflict", () => {
        const strict = resolvePluangCoins(coins, COIN_MAP, DB, new Map());
        expect(strict.conflicts).toEqual([
            { symbol: "PEPE", candidates: [DB[3]!, DB[4]!] },
        ]);
        expect(
            strict.resolved.some((item) => item.coin.symbol === "PEPE"),
        ).toBe(false);
    });

    test("a single lister coin with the ticker is reused", () => {
        expect(bySymbol.get("SUI")).toMatchObject({
            cmcId: 20947,
            source: "db",
        });
    });

    test("a stale slug with no ticker match gets a synthetic id", () => {
        const tuna = bySymbol.get("TUNA");
        expect(tuna?.source).toBe("synthetic");
        expect(tuna?.cmcId).toBeGreaterThanOrEqual(1_999_000);
        expect(tuna?.dbCoin).toBeUndefined();
    });
});

describe("pluang snapshot", () => {
    const { coins } = normalizePluangCoins(RAW);
    const resolution = resolvePluangCoins(coins, COIN_MAP, DB);
    const snapshot = buildPluangSnapshot(resolution);

    test("marks the exchange unregistered and IDR-quoted", () => {
        expect(snapshot.source).toBe("pluang-public");
        expect(snapshot.exchanges).toEqual([
            expect.objectContaining({
                cmcId: PLUANG_EXCHANGE_CMC_ID,
                slug: "pluang",
                name: "Pluang",
                baseCurrency: "idr",
                registeredOnCmc: false,
            }),
        ]);
        expect(PLUANG_EXCHANGE_CMC_ID).toBe(42071);
    });

    test("markets use Pluang's ticker, all IDR", () => {
        expect(
            snapshot.markets.map((market) => [
                market.exchangeSymbol,
                market.cryptocurrencyCmcId,
            ]),
        ).toEqual([
            ["BTC", 1],
            ["PEPE", 24478],
            ["SUI", 20947],
            [
                "TUNA",
                resolution.resolved.find((i) => i.coin.symbol === "TUNA")!
                    .cmcId,
            ],
            ["USDT", 825],
        ]);
        expect(
            snapshot.markets.every(
                (market) =>
                    market.quoteCurrencyId === QuoteCurrency.IDR &&
                    market.tradeEnabled,
            ),
        ).toBe(true);
    });

    test("only coins lister does not know are created", () => {
        // PEPE resolves to an existing lister row through the alias, so the
        // synthetic TUNA is the only new coin.
        expect(snapshot.cryptocurrencies).toEqual([
            {
                cmcId: resolution.resolved.find(
                    (item) => item.coin.symbol === "TUNA",
                )!.cmcId,
                name: "DefiTuna",
                symbol: "TUNA",
                slug: "tuna",
                logo: "https://image-cdn.pluang.com/icons/light/cryptocurrency/asset-icons/tuna_v1.svg",
            },
        ]);
    });

    test("report totals", () => {
        const report = buildPluangReport(
            normalizePluangCoins(RAW),
            resolution,
            new Date("2026-12-10T00:00:00Z"),
        );

        expect(report.totals).toEqual({
            idrCoins: 5,
            withOrderBook: 3,
            resolved: 5,
            fromCmc: 2,
            fromDb: 1,
            fromAlias: 1,
            synthetic: 1,
            conflicts: 0,
            skipped: 2,
        });
        expect(report.resolved.find((item) => item.symbol === "USDT")).toEqual({
            symbol: "USDT",
            name: "Tether USDT",
            cmcId: 825,
            source: "cmc",
            hasOrderBook: false,
        });
    });
});
