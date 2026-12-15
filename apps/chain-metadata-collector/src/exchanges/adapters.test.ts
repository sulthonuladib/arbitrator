import { describe, expect, test } from "bun:test";

import { parseIndodaxPublic, parseIndodaxV2 } from "./indodax";
import { parseLbankAssetConfigs } from "./lbank";
import { parseMobeeCurrencies, parseMobeeSummary } from "./mobee";
import { parseOkxFeeInfos } from "./okx";
import { parsePintu } from "./pintu";
import { parsePluangFees, parsePluangSymbols } from "./pluang";
import { parseReku } from "./reku";
import { parseTokocrypto } from "./tokocrypto";

describe("Indodax adapter", () => {
    test("public fallback closes both directions under maintenance", () => {
        const rows = parseIndodaxPublic([
            {
                traded_currency: "btc",
                traded_currency_unit: "BTC",
                disable_deposit: true,
            },
            { traded_currency: "btc" },
            { traded_currency: "rvn", is_maintenance: 1 },
        ]);

        expect(rows).toHaveLength(2);
        expect(rows[0]?.exchangeSymbol).toBe("BTC");
        expect(rows[0]?.depositEnabled).toBe(false);
        expect(rows[0]?.withdrawEnabled).toBe(true);
        expect(rows[1]?.depositEnabled).toBe(false);
        expect(rows[1]?.withdrawEnabled).toBe(false);
    });

    test("Trade API 2.0 folds MAINNET onto the coin symbol and honors coin-wide switches", () => {
        const rows = parseIndodaxV2([
            {
                coin: "BTC",
                depositAllEnable: true,
                withdrawAllEnable: true,
                networkList: [
                    {
                        network: "MAINNET",
                        depositEnable: true,
                        withdrawEnable: true,
                        contractAddress: "",
                    },
                ],
            },
            {
                coin: "USDT",
                depositAllEnable: true,
                withdrawAllEnable: false,
                networkList: [
                    {
                        network: "TRC20",
                        depositEnable: true,
                        withdrawEnable: true,
                        contractAddress: "TR7",
                    },
                ],
            },
        ]);

        expect(rows).toHaveLength(2);
        expect(rows[0]?.network).toBe("BTC");
        expect(rows[0]?.networkHint).toBe("MAINNET");
        expect(rows[0]?.contractAddress).toBeUndefined();
        expect(rows[1]?.depositEnabled).toBe(true);
        expect(rows[1]?.withdrawEnabled).toBe(false);
        expect(rows[1]?.contractAddress).toBe("TR7");
    });

    test("Trade API 2.0 error body throws with its message", () => {
        expect(() =>
            parseIndodaxV2({ code: -1002, msg: "Invalid credentials" }),
        ).toThrow("Invalid credentials");
    });
});

describe("Pintu adapter", () => {
    test("lists blockchains per coin without state and dedupes", () => {
        const rows = parsePintu({
            code: "success",
            payload: [
                {
                    currencyGroup: "USDT",
                    wallets: [
                        { blockchain: "Ethereum", tokenType: "ERC-20" },
                        {
                            blockchain: "Binance Smartchain",
                            tokenType: "BEP-20",
                        },
                        { blockchain: "Ethereum", tokenType: "ERC20" },
                    ],
                },
                {
                    currencyGroup: "",
                    wallets: [{ blockchain: "Solana" }],
                },
            ],
        });

        expect(rows).toHaveLength(2);
        expect(rows[0]?.network).toBe("Ethereum");
        expect(rows[0]?.networkHint).toBe("ERC-20");
        expect(rows.every((row) => row.depositEnabled)).toBe(true);
        expect(rows.every((row) => row.withdrawEnabled)).toBe(true);
    });
});

describe("Reku adapter", () => {
    test("maps coin-level deposit/withdraw flags and keeps the first duplicate", () => {
        const rows = parseReku({
            result: [
                {
                    accountcode: "BTC",
                    enablecreatewallet: 1,
                    enablesendfund: 0,
                },
                {
                    accountcode: "eth",
                    enablecreatewallet: "1",
                    enablesendfund: true,
                },
                {
                    accountcode: "ETH",
                    enablecreatewallet: 0,
                    enablesendfund: 0,
                },
            ],
        });

        expect(rows).toHaveLength(2);
        expect(rows[0]?.depositEnabled).toBe(true);
        expect(rows[0]?.withdrawEnabled).toBe(false);
        expect(rows[1]?.exchangeSymbol).toBe("ETH");
        expect(rows[1]?.network).toBe("");
        expect(rows[1]?.depositEnabled).toBe(true);
        expect(rows[1]?.withdrawEnabled).toBe(true);
    });

    test("throws when the result list is missing", () => {
        expect(() => parseReku({ error: "x" })).toThrow("Reku error");
    });
});

describe("Tokocrypto adapter", () => {
    test("uses network-level flags and joins Binance contracts", () => {
        const rows = parseTokocrypto(
            {
                code: 0,
                data: {
                    list: [
                        {
                            asset: "USDT",
                            legalMoney: 0,
                            networks: [
                                {
                                    network: "BSC",
                                    networkName: "BNB Smart Chain (BEP20)",
                                    depositEnable: 1,
                                    withdrawEnable: 0,
                                },
                                {
                                    network: "TRX",
                                    networkName: "Tron (TRC20)",
                                    depositEnable: 1,
                                    withdrawEnable: 1,
                                },
                            ],
                        },
                        {
                            asset: "IDR",
                            legalMoney: 1,
                            networks: [
                                {
                                    network: "FIAT_MONEY",
                                    depositEnable: 1,
                                    withdrawEnable: 1,
                                },
                            ],
                        },
                    ],
                },
            },
            new Map([["USDT|BSC", "0x55d3"]]),
        );

        expect(rows).toHaveLength(2);
        expect(rows[0]?.network).toBe("BSC");
        expect(rows[0]?.networkHint).toBe("BNB Smart Chain (BEP20)");
        expect(rows[0]?.depositEnabled).toBe(true);
        expect(rows[0]?.withdrawEnabled).toBe(false);
        expect(rows[0]?.contractAddress).toBe("0x55d3");
        expect(rows[1]?.network).toBe("TRX");
    });
});

describe("LBank adapter", () => {
    test("maps canDeposit/canDraw/contractInfo and skips unknown assets", () => {
        const rows = parseLbankAssetConfigs(
            {
                result: "true",
                data: [
                    {
                        assetCode: "usdt",
                        chainName: "bep20(bsc)",
                        canDeposit: true,
                        canDraw: true,
                        contractInfo: "0x55d3",
                    },
                    {
                        assetCode: "usdt",
                        chainName: "trc20",
                        canDeposit: false,
                        canDraw: true,
                        contractInfo: "TR7",
                    },
                ],
            },
            "usdt",
        );

        expect(rows).toHaveLength(2);
        expect(rows[0]?.exchangeSymbol).toBe("USDT");
        expect(rows[0]?.network).toBe("bep20(bsc)");
        expect(rows[1]?.depositEnabled).toBe(false);
        expect(rows[1]?.withdrawEnabled).toBe(true);
        expect(
            parseLbankAssetConfigs(
                { result: "false", error_code: 10701, msg: "Invalid" },
                "nope",
            ),
        ).toHaveLength(0);
    });
});

describe("Pluang adapter", () => {
    test("lists send/receive networks and recovers missing symbols by id", () => {
        const symbols = parsePluangSymbols({
            statusCode: 200,
            data: [
                { id: 10005, symbol: "USDT" },
                { id: 10744, symbol: "ASTER" },
            ],
        });

        const rows = parsePluangFees(
            {
                statusCode: 200,
                data: {
                    content: [
                        {
                            cryptoCurrencyId: 10005,
                            symbol: "USDT",
                            network: [
                                { network: "BNB Smart Chain (BEP20)" },
                                { network: "Tron (TRC20)" },
                            ],
                        },
                        {
                            cryptoCurrencyId: 10744,
                            network: [{ network: "Ethereum (ERC20)" }],
                        },
                    ],
                },
            },
            symbols,
        );

        expect(rows).toHaveLength(3);
        expect(rows[0]?.exchangeSymbol).toBe("USDT");
        expect(rows[1]?.network).toBe("Tron (TRC20)");
        expect(rows[2]?.exchangeSymbol).toBe("ASTER");
        expect(rows.every((row) => row.depositEnabled)).toBe(true);
        expect(rows.every((row) => row.withdrawEnabled)).toBe(true);
    });
});

describe("Mobee adapter", () => {
    test("parses Open API currencies and networks", () => {
        const rows = parseMobeeCurrencies({
            data: [
                {
                    symbol: "BTC",
                    name: "Bitcoin",
                    networks: [{ id: 1, name: "Bitcoin" }],
                },
                {
                    symbol: "USDT",
                    networks: [
                        { id: 2, name: "TRC20" },
                        { id: 3, name: "BSC" },
                    ],
                },
            ],
        });

        expect(rows).toHaveLength(3);
        expect(rows[0]?.exchangeSymbol).toBe("BTC");
        expect(rows[1]?.network).toBe("TRC20");
        expect(rows.every((row) => row.depositEnabled)).toBe(true);
    });

    test("public fallback keeps only IDR coins on the placeholder", () => {
        const rows = parseMobeeSummary({
            is_success: true,
            data: [
                {
                    tag_name: "All",
                    coins: [
                        {
                            exchange_ticker: "BTC",
                            market_summary: [{ pair_ticker: "IDR" }],
                        },
                        {
                            exchange_ticker: "USDT",
                            market_summary: [{ pair_ticker: "USDT" }],
                        },
                    ],
                },
            ],
        });

        expect(rows).toHaveLength(1);
        expect(rows[0]?.exchangeSymbol).toBe("BTC");
        expect(rows[0]?.network).toBe("");
    });
});

describe("OKX adapter", () => {
    test("keyless fee catalogue emits networks as open, ignoring empty labels", () => {
        const rows = parseOkxFeeInfos({
            code: 0,
            data: [
                {
                    symbol: "usdt",
                    fullName: "Tether",
                    networkName: ["Ethereum (ERC20)", "Tron (TRC20)"],
                },
                { symbol: "ABC", networkName: ["", "Solana"] },
                { symbol: "", networkName: ["Solana"] },
            ],
        });

        expect(rows).toHaveLength(3);
        expect(rows[0]?.exchangeSymbol).toBe("USDT");
        expect(rows[0]?.coinName).toBe("Tether");
        expect(rows[1]?.network).toBe("Tron (TRC20)");
        expect(rows[2]?.exchangeSymbol).toBe("ABC");
        expect(rows[2]?.network).toBe("Solana");
        expect(rows.every((row) => row.depositEnabled)).toBe(true);
        expect(rows.every((row) => row.withdrawEnabled)).toBe(true);
    });

    test("fee catalogue error body throws", () => {
        expect(() =>
            parseOkxFeeInfos({ code: 50011, msg: "rate limited" }),
        ).toThrow("rate limited");
    });
});
