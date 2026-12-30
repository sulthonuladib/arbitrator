import { describe, expect, test } from "bun:test";

import { QuoteCurrency } from "./config";
import {
    applyGateCategories,
    parseAsterPairs,
    parseBinancePairs,
    parseBitgetPairs,
    parseBybitInstruments,
    parseGatePairs,
    parseHtxPairs,
    parseKucoinPairs,
    parseLbankPairs,
    parseMexcPairs,
    parseOkxPairs,
    parseRekuPairs,
    parseTokocryptoPairs,
} from "./exchange-api";

describe("binance live parser", () => {
    test("keeps USDT trading pairs and follows status", () => {
        const pairs = parseBinancePairs(
            {
                symbols: [
                    { baseAsset: "BTC", quoteAsset: "USDT", status: "TRADING" },
                    { baseAsset: "EOS", quoteAsset: "USDT", status: "BREAK" },
                    { baseAsset: "ETH", quoteAsset: "BTC", status: "TRADING" },
                ],
            },
            QuoteCurrency.USDT,
        );

        expect(pairs).toEqual([
            {
                exchangeSymbol: "BTC",
                quoteCurrencyId: QuoteCurrency.USDT,
                tradeEnabled: true,
                kind: "token",
            },
            {
                exchangeSymbol: "EOS",
                quoteCurrencyId: QuoteCurrency.USDT,
                tradeEnabled: false,
                kind: "token",
            },
        ]);
    });

    test("rejects a malformed body", () => {
        expect(() => parseBinancePairs({}, QuoteCurrency.USDT)).toThrow(
            "expected symbols array",
        );
    });
});

describe("kucoin live parser", () => {
    test("keeps USDT pairs and follows enableTrading", () => {
        const pairs = parseKucoinPairs(
            {
                code: "200000",
                data: [
                    {
                        baseCurrency: "ARC",
                        quoteCurrency: "USDT",
                        enableTrading: true,
                    },
                    {
                        baseCurrency: "OLD",
                        quoteCurrency: "USDT",
                        enableTrading: false,
                    },
                ],
            },
            QuoteCurrency.USDT,
        );

        expect(
            pairs.map((pair) => [pair.exchangeSymbol, pair.tradeEnabled]),
        ).toEqual([
            ["ARC", true],
            ["OLD", false],
        ]);
    });

    test("throws on a non-success code", () => {
        expect(() =>
            parseKucoinPairs({ code: "400000" }, QuoteCurrency.USDT),
        ).toThrow("kucoin symbols error");
    });
});

describe("bybit live parser", () => {
    test("marks xstocks as stock and keeps Trading state", () => {
        const pairs = parseBybitInstruments(
            {
                retCode: 0,
                result: {
                    list: [
                        {
                            baseCoin: "BTC",
                            quoteCoin: "USDT",
                            status: "Trading",
                        },
                        {
                            baseCoin: "NVDAX",
                            quoteCoin: "USDT",
                            status: "Trading",
                            symbolType: "xstocks",
                        },
                    ],
                },
            },
            QuoteCurrency.USDT,
        );

        expect(pairs.map((pair) => [pair.exchangeSymbol, pair.kind])).toEqual([
            ["BTC", "token"],
            ["NVDAX", "stock"],
        ]);
    });
});

describe("mexc live parser", () => {
    test("keeps status 1 and rejects non-spot pairs", () => {
        const pairs = parseMexcPairs(
            {
                symbols: [
                    {
                        baseAsset: "BTC",
                        quoteAsset: "USDT",
                        status: "1",
                        isSpotTradingAllowed: true,
                    },
                    {
                        baseAsset: "OLD",
                        quoteAsset: "USDT",
                        status: "2",
                    },
                    {
                        baseAsset: "FUT",
                        quoteAsset: "USDT",
                        status: "1",
                        isSpotTradingAllowed: false,
                    },
                ],
            },
            QuoteCurrency.USDT,
        );

        expect(
            pairs.map((pair) => [pair.exchangeSymbol, pair.tradeEnabled]),
        ).toEqual([
            ["BTC", true],
            ["OLD", false],
            ["FUT", false],
        ]);
    });

    test("marks tokenized stocks from fullName as stock, keeps regular Ondo", () => {
        const pairs = parseMexcPairs(
            {
                symbols: [
                    {
                        baseAsset: "TSLAON",
                        quoteAsset: "USDT",
                        status: "1",
                        fullName: "Tesla (Ondo)",
                    },
                    {
                        baseAsset: "ONDO",
                        quoteAsset: "USDT",
                        status: "1",
                        fullName: "Ondo",
                    },
                    {
                        baseAsset: "METAX",
                        quoteAsset: "USDT",
                        status: "1",
                        fullName: "Meta xStock",
                    },
                ],
            },
            QuoteCurrency.USDT,
        );

        expect(pairs.map((pair) => [pair.exchangeSymbol, pair.kind])).toEqual([
            ["TSLAON", "stock"],
            ["ONDO", "token"],
            ["METAX", "stock"],
        ]);
    });
});

describe("lbank live parser", () => {
    test("flags leveraged tokens", () => {
        const pairs = parseLbankPairs(
            { data: ["btc_usdt", "btc3l_usdt", "eth_btc"] },
            QuoteCurrency.USDT,
        );

        expect(pairs.map((pair) => [pair.exchangeSymbol, pair.kind])).toEqual([
            ["BTC", "token"],
            ["BTC3L", "leveraged"],
        ]);
    });
});

describe("gate live parser", () => {
    test("marks xStock/Ondo base names as stock, keeps regular ONDO", () => {
        const pairs = parseGatePairs(
            [
                {
                    base: "TSLAON",
                    quote: "USDT",
                    trade_status: "tradable",
                    base_name: "Tesla Ondo Tokenized",
                },
                {
                    base: "ONDO",
                    quote: "USDT",
                    trade_status: "tradable",
                    base_name: "Ondo Finance",
                },
                {
                    base: "COINX",
                    quote: "USDT",
                    trade_status: "tradable",
                    base_name: "Coinbase xStock",
                },
            ],
            QuoteCurrency.USDT,
        );

        expect(pairs.map((pair) => [pair.exchangeSymbol, pair.kind])).toEqual([
            ["TSLAON", "stock"],
            ["ONDO", "token"],
            ["COINX", "stock"],
        ]);
    });

    test("keeps tradable USDT pairs and marks stock categories", () => {
        const pairs = parseGatePairs(
            [
                {
                    base: "ZIL",
                    quote: "USDT",
                    trade_status: "untradable",
                    base_name: "Zilliqa",
                },
                {
                    base: "AAPLG",
                    quote: "USDT",
                    trade_status: "tradable",
                    base_name: "Apple",
                },
                {
                    base: "DOGE3S",
                    quote: "USDT",
                    trade_status: "tradable",
                },
            ],
            QuoteCurrency.USDT,
        );

        const withCategories = applyGateCategories(pairs, [
            { currency: "AAPLG", category: ["gstocks", "stocks"] },
            { currency: "DOGE3S", category: [] },
        ]);

        expect(
            withCategories.map((pair) => [
                pair.exchangeSymbol,
                pair.tradeEnabled,
                pair.kind,
            ]),
        ).toEqual([
            ["ZIL", false, "token"],
            ["AAPLG", true, "stock"],
            ["DOGE3S", true, "leveraged"],
        ]);
    });
});

describe("okx live parser", () => {
    test("keeps live USDT pairs and marks stock instCategory", () => {
        const pairs = parseOkxPairs(
            {
                code: "0",
                data: [
                    {
                        baseCcy: "BTC",
                        quoteCcy: "USDT",
                        state: "live",
                        instCategory: "1",
                    },
                    {
                        baseCcy: "XAAPL",
                        quoteCcy: "USDT",
                        state: "live",
                        instCategory: "3",
                    },
                    {
                        baseCcy: "OLD",
                        quoteCcy: "USDT",
                        state: "suspend",
                    },
                ],
            },
            QuoteCurrency.USDT,
        );

        expect(
            pairs.map((pair) => [
                pair.exchangeSymbol,
                pair.tradeEnabled,
                pair.kind,
            ]),
        ).toEqual([
            ["BTC", true, "token"],
            ["XAAPL", true, "stock"],
            ["OLD", false, "token"],
        ]);
    });
});

describe("bitget live parser", () => {
    test("keeps mixed-case tickers, marks r-prefixed stocks", () => {
        const pairs = parseBitgetPairs(
            {
                code: "00000",
                data: [
                    { baseCoin: "rCVCO", quoteCoin: "USDT", status: "online" },
                    { baseCoin: "weETH", quoteCoin: "USDT", status: "halt" },
                ],
            },
            QuoteCurrency.USDT,
        );

        expect(
            pairs.map((pair) => [
                pair.exchangeSymbol,
                pair.tradeEnabled,
                pair.kind,
            ]),
        ).toEqual([
            ["rCVCO", true, "stock"],
            ["weETH", false, "token"],
        ]);
    });
});

describe("htx live parser", () => {
    test("drops offline pairs and classifies etp/stock tags", () => {
        const pairs = parseHtxPairs(
            {
                status: "ok",
                data: [
                    {
                        "base-currency": "btc",
                        "quote-currency": "usdt",
                        state: "online",
                    },
                    {
                        "base-currency": "old",
                        "quote-currency": "usdt",
                        state: "offline",
                    },
                    {
                        "base-currency": "nvda",
                        "quote-currency": "usdt",
                        state: "online",
                        tags: "tradfi,stock",
                    },
                    {
                        "base-currency": "btc3s",
                        "quote-currency": "usdt",
                        state: "online",
                        tags: "etp,nav",
                    },
                ],
            },
            QuoteCurrency.USDT,
        );

        expect(pairs.map((pair) => [pair.exchangeSymbol, pair.kind])).toEqual([
            ["BTC", "token"],
            ["NVDA", "stock"],
            ["BTC3S", "leveraged"],
        ]);
    });
});

describe("aster live parser", () => {
    test("keeps USDT markets and drops trial and mismatched tickers", () => {
        const row = (baseAsset: string, quoteAsset: string) => ({
            baseAsset,
            quoteAsset,
            status: "TRADING",
        });

        const pairs = parseAsterPairs(
            {
                symbols: [
                    row("ASTER", "USDT"),
                    row("WLFI", "USD1"),
                    row("TEST", "USDT"),
                    row("TEST2", "USDT"),
                    row("PUMPBTC", "USDT"),
                ],
            },
            QuoteCurrency.USDT,
        );

        expect(pairs.map((pair) => pair.exchangeSymbol)).toEqual(["ASTER"]);
    });
});

describe("reku live parser", () => {
    test("keeps only Pro Mode coins (is_pro) and reads status", () => {
        const pairs = parseRekuPairs(
            [
                { cd: "BTC", n: "Bitcoin", status: 1, is_pro: true },
                { cd: "OLD", status: 6, is_pro: true },
                { cd: "LITE", n: "Lite Coin", status: 1, is_pro: false },
            ],
            QuoteCurrency.IDR,
        );

        expect(pairs).toEqual([
            {
                exchangeSymbol: "BTC",
                name: "Bitcoin",
                quoteCurrencyId: QuoteCurrency.IDR,
                tradeEnabled: true,
                kind: "token",
            },
            {
                exchangeSymbol: "OLD",
                quoteCurrencyId: QuoteCurrency.IDR,
                tradeEnabled: false,
                kind: "token",
            },
        ]);
    });
});

describe("tokocrypto live parser", () => {
    test("keeps IDR pairs and reads the display name", () => {
        const pairs = parseTokocryptoPairs(
            {
                code: 0,
                data: {
                    list: [
                        {
                            baseAsset: "USDC",
                            quoteAsset: "IDR",
                            name: "USDC",
                        },
                        { baseAsset: "BTC", quoteAsset: "USDT" },
                    ],
                },
            },
            QuoteCurrency.IDR,
        );

        expect(pairs).toEqual([
            {
                exchangeSymbol: "USDC",
                name: "USDC",
                quoteCurrencyId: QuoteCurrency.IDR,
                tradeEnabled: true,
                kind: "token",
            },
        ]);
    });
});
