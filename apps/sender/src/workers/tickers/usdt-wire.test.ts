import { describe, expect, test } from "bun:test";

import * as bitget from "./bitget-wire";
import * as bybit from "./bybit-wire";
import * as gate from "./gate-wire";
import * as kucoin from "./kucoin-wire";
import * as lbank from "./lbank-wire";
import * as mexc from "./mexc-wire";
import * as okx from "./okx-wire";

// Frames below are live captures (2026-12-12/13), trimmed only where noted.

describe("bybit", () => {
    test("pair and frames", () => {
        expect(bybit.pairFor(" btc ")).toBe("BTCUSDT");
        expect(JSON.parse(bybit.subscribeFrame(["BTCUSDT"], "s1"))).toEqual({
            op: "subscribe",
            req_id: "s1",
            args: ["tickers.BTCUSDT"],
        });
    });
    test("tick", () => {
        const frame =
            '{"topic":"tickers.BTCUSDT","ts":1797096038869,"type":"snapshot","cs":121292602209,"data":{"symbol":"BTCUSDT","lastPrice":"47874.5","highPrice24h":"48301.3","lowPrice24h":"46410","prevPrice24h":"46792.1","volume24h":"9543.780428","turnover24h":"452758999.62061084","price24hPcnt":"0.0231","usdIndexPrice":"47847.234062"}}';
        expect(bybit.parseFrame(frame)).toEqual({
            type: "tick",
            pair: "BTCUSDT",
            price: 47874.5,
        });
    });
    test("ack and whole-frame failure", () => {
        expect(
            bybit.parseFrame(
                '{"success":true,"ret_msg":"subscribe","conn_id":"dcbq2j9kha1hlkiv00j0-18u0v","req_id":"1","op":"subscribe"}',
            ),
        ).toEqual({ type: "ack", reqId: "1", ok: true });
        expect(
            bybit.parseFrame(
                '{"success":false,"ret_msg":"Invalid symbol :[tickers.BCCUSDT]","conn_id":"dcbq39sormduq4c7j68g-19p53","req_id":"0","op":"subscribe"}',
            ),
        ).toEqual({
            type: "failed",
            reqId: "0",
            invalid: ["BCCUSDT"],
            message: "Invalid symbol :[tickers.BCCUSDT]",
        });
    });
});

describe("okx", () => {
    test("tick", () => {
        const frame =
            '{"arg":{"channel":"tickers","instId":"BTC-USDT"},"data":[{"instType":"SPOT","instId":"BTC-USDT","last":"47877.9","lastSz":"0.00154476","askPx":"47869.9","askSz":"0.41920284","bidPx":"47869.8","bidSz":"0.04166021","open24h":"46788.4","high24h":"48300","low24h":"46400","sodUtc0":"46966.4","sodUtc8":"48101.2","volCcy24h":"285072986.729765244","vol24h":"6016.93411674","ts":"1797096039363"}]}';
        expect(okx.parseFrame(frame)).toEqual({
            type: "tick",
            pair: "BTC-USDT",
            price: 47877.9,
        });
        expect(okx.pairFor("btc")).toBe("BTC-USDT");
    });
    test("rejection names the instId in the message", () => {
        const frame =
            '{"event":"error","msg":"Subscribe failed, wrong URL or channel:tickers,instId:BCC-USDT doesn\'t exist. Please use the correct URL, channel and parameters referring to API document.","code":"60018","connId":"b38c7354"}';
        expect(okx.parseFrame(frame)).toMatchObject({
            type: "rejected",
            pair: "BCC-USDT",
        });
    });
    test("pong and acks are ignored", () => {
        expect(okx.parseFrame("pong")).toEqual({ type: "other" });
        expect(
            okx.parseFrame(
                '{"event":"subscribe","arg":{"channel":"tickers","instId":"BTC-USDT"},"connId":"4b620bbc"}',
            ),
        ).toEqual({ type: "other" });
    });
});

describe("bitget", () => {
    test("tick", () => {
        const frame =
            '{"action":"snapshot","arg":{"instType":"SPOT","channel":"ticker","instId":"BTCUSDT"},"data":[{"instId":"BTCUSDT","lastPr":"47865.22","open24h":"48104.19","high24h":"48285.2","low24h":"46405.37","change24h":"0.02300","bidPr":"47865.22","askPr":"47865.23","bidSz":"0.409885","askSz":"0.330152","baseVolume":"6049.35889","quoteVolume":"287194320.135014","openUtc":"46963.97","changeUtc24h":"0.01919","ts":"1797096040285"}],"ts":1797096040290}';
        expect(bitget.parseFrame(frame)).toEqual({
            type: "tick",
            pair: "BTCUSDT",
            price: 47865.22,
        });
    });
    test("rejection", () => {
        const frame =
            '{"event":"error","arg":{"instType":"SPOT","channel":"ticker","instId":"BCCUSDT"},"code":30001,"msg":"instType:SPOT,channel:ticker,instId:BCCUSDT,precision:null doesn\'t exist","op":"subscribe"}';
        expect(bitget.parseFrame(frame)).toMatchObject({
            type: "rejected",
            pair: "BCCUSDT",
        });
        expect(bitget.parseFrame("pong")).toEqual({ type: "other" });
    });
});

describe("gate", () => {
    test("update", () => {
        const frame =
            '{"time":1797095998,"time_ms":1797095998862,"channel":"spot.tickers","event":"update","result":{"currency_pair":"BTC_USDT","last":"47882.6","lowest_ask":"47882.7","highest_bid":"47882.6","change_percentage":"2.3382","base_volume":"10933.53076","quote_volume":"518319983.4076441","high_24h":"48293.2"}}'; // trimmed
        expect(gate.parseFrame(frame)).toEqual({
            type: "tick",
            pair: "BTC_USDT",
            price: 47882.6,
        });
        expect(gate.pairFor("btc")).toBe("BTC_USDT");
    });
    test("one unknown pair fails the frame", () => {
        const frame =
            '{"time":1797095983,"time_ms":1797095983694,"id":1,"conn_id":"e9f05e2203497991","trace_id":"eace7181148ea274bded719e36383ad1","channel":"spot.tickers","event":"subscribe","payload":["BTC_USDT","ETH_USDT","NOPE_USDT","SOL_USDT","XRP_USDT","DOGE_USDT"],"error":{"code":2,"message":"unknown currency pair: NOPE_USDT"},"result":{"status":"fail"},"requestId":"eace7181148ea274bded719e36383ad1"}';
        expect(gate.parseFrame(frame)).toEqual({
            type: "failed",
            invalid: ["NOPE_USDT"],
            payload: [
                "BTC_USDT",
                "ETH_USDT",
                "NOPE_USDT",
                "SOL_USDT",
                "XRP_USDT",
                "DOGE_USDT",
            ],
            message: "unknown currency pair: NOPE_USDT",
        });
    });
    test("success ack is ignored", () => {
        const frame =
            '{"time":1797095998,"time_ms":1797095998637,"id":1,"conn_id":"c1de4b9258f033ea","trace_id":"738fed65ec50d4bbffc3b735b3c94261","channel":"spot.tickers","event":"subscribe","payload":["BTC_USDT","ETH_USDT"],"result":{"status":"success"},"requestId":"738fed65ec50d4bbffc3b735b3c94261"}';
        expect(gate.parseFrame(frame)).toEqual({ type: "other" });
    });
    test("REST seed", () => {
        const body = [
            {
                currency_pair: "MSFTON_USDT",
                last: "441.86",
                lowest_ask: "442.13",
                highest_bid: "441.36",
                change_percentage: "0.07",
            },
        ];
        expect(gate.parseTickersRest(body).get("MSFTON_USDT")).toBe(441.86);
        expect(gate.parseTickersRest({ label: "error" }).size).toBe(0);
    });
});

describe("kucoin", () => {
    test("tick (topic carries the symbol, subject is constant)", () => {
        const frame =
            '{"topic":"/market/ticker:TRX-USDT","type":"message","subject":"trade.ticker","data":{"bestAsk":"0.2721","bestAskSize":"8006.38","bestBid":"0.272","bestBidSize":"27239.34","price":"0.2721","sequence":"2181943744","size":"136.25","time":1797095686537}}';
        expect(kucoin.parseFrame(frame)).toEqual({
            type: "tick",
            pair: "TRX-USDT",
            price: 0.2721,
        });
    });
    test("topic cap error", () => {
        const frame =
            '{"id":"1","type":"error","code":509,"data":"exceed max subscription count limitation of 100 per time"}';
        expect(kucoin.parseFrame(frame)).toEqual({
            type: "error",
            message:
                "509 exceed max subscription count limitation of 100 per time",
        });
        expect(kucoin.parseFrame('{"id":"1","type":"ack"}')).toEqual({
            type: "other",
        });
    });
    test("subscribe joins symbols into one topic", () => {
        expect(
            JSON.parse(kucoin.subscribeFrame(["BTC-USDT", "ETH-USDT"])).topic,
        ).toBe("/market/ticker:BTC-USDT,ETH-USDT");
    });
    test("bullet and symbols", () => {
        const bullet = {
            code: "200000",
            data: {
                token: "tok",
                instanceServers: [
                    {
                        endpoint: "wss://ws-api-spot.kucoin.com/",
                        pingInterval: 18000,
                    },
                ],
            },
        };
        expect(kucoin.parseBullet(bullet, "c1")).toEqual({
            url: "wss://ws-api-spot.kucoin.com/?token=tok&connectId=c1",
            pingIntervalMs: 18000,
        });
        expect(() => kucoin.parseBullet({}, "c1")).toThrow();
        const symbols = kucoin.parseSymbolsRest({
            data: [
                {
                    symbol: "BTC-USDT",
                    quoteCurrency: "USDT",
                    enableTrading: true,
                },
                {
                    symbol: "OLD-USDT",
                    quoteCurrency: "USDT",
                    enableTrading: false,
                },
                {
                    symbol: "ETH-BTC",
                    quoteCurrency: "BTC",
                    enableTrading: true,
                },
            ],
        });
        expect([...symbols]).toEqual(["BTC-USDT"]);
    });
});

describe("mexc", () => {
    // One whole `spot@public.miniTickers.v3.api.pb@UTC+8` push (13 items).
    const FRAME =
        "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";

    test("decodes every item of an all-symbols push", () => {
        const ticks = mexc.decodeMiniTickers(Buffer.from(FRAME, "base64"));
        expect(ticks).toHaveLength(13);
        expect(ticks).toContainEqual({ pair: "BTCUSDT", price: 47892.89 });
        expect(ticks).toContainEqual({ pair: "ETHUSDT", price: 1464.32 });
        expect(ticks).toContainEqual({ pair: "XLMBTC", price: 0.000002578 });
    });
    test("control frames", () => {
        expect(
            mexc.controlError(
                '{"id":0,"code":0,"msg":"spot@public.miniTickers.v3.api.pb@UTC+8"}',
            ),
        ).toBeUndefined();
        expect(
            mexc.controlError('{"id":0,"code":0,"msg":"PONG"}'),
        ).toBeUndefined();
        expect(
            mexc.controlError(
                '{"id":0,"code":0,"msg":"Not Subscribed successfully! [spot@public.miniTicker.v3.api.pb@NOPEUSDT@UTC+8].  Reason： Blocked! "}',
            ),
        ).toContain("Blocked");
    });
    test("REST catalogue", () => {
        expect(
            mexc
                .parsePricesRest([{ symbol: "METALUSDT", price: "0.07925" }])
                .get("METALUSDT"),
        ).toBe(0.07925);
        const tradable = mexc.parseExchangeInfo({
            symbols: [
                {
                    symbol: "BTCUSDT",
                    quoteAsset: "USDT",
                    status: "1",
                    isSpotTradingAllowed: true,
                },
                {
                    symbol: "HALTUSDT",
                    quoteAsset: "USDT",
                    status: "1",
                    isSpotTradingAllowed: false,
                },
                {
                    symbol: "BTCUSDC",
                    quoteAsset: "USDC",
                    status: "1",
                    isSpotTradingAllowed: true,
                },
            ],
        });
        expect([...tradable]).toEqual(["BTCUSDT"]);
    });
});

describe("lbank", () => {
    test("tick", () => {
        const frame =
            '{"ts":1797095880790,"tps":{"ch":"spot","t":"tick","p":{"pairs":["BTC_USDT"]}},"data":{"s":"BTC_USDT","p":"47860.66","t":1797095880311,"c":"0.0227","o":"46800.04","h":"48288.74","l":"46408.73","v":"3573.1985","tv":"169615021.9300"}}';
        expect(lbank.parseFrame(frame)).toEqual({
            type: "tick",
            pair: "BTC_USDT",
            price: 47860.66,
        });
        expect(lbank.pairFor("btc")).toBe("BTC_USDT");
    });
    test("per-pair acks", () => {
        const ok =
            '{"data":{"op":"sub","code":200,"message":"success"},"sessionId":"/172.30.1.237:47200e2e231fc-2653-4ed5-b7b0-8047de365e78","tid":"t0","tps":{"ch":"spot","p":{"pairs":["ETH_USDT"]},"t":"tick"},"ts":1797095880790}';
        expect(lbank.parseFrame(ok)).toEqual({
            type: "ack",
            action: "sub",
            pair: "ETH_USDT",
            code: 200,
            message: "success",
        });
        // Same shape, observed with code 40002 for an unknown pair.
        const unknown =
            '{"data":{"op":"sub","code":40002,"message":"symbol not found: NOPEZZ_USDT"},"tid":"s1","tps":{"ch":"spot","p":{"pairs":["NOPEZZ_USDT"]},"t":"tick"},"ts":1797095880790}';
        expect(lbank.parseFrame(unknown)).toMatchObject({
            type: "ack",
            pair: "NOPEZZ_USDT",
            code: 40002,
        });
    });
    test("ping and frames", () => {
        expect(lbank.parseFrame('{"op":"ping","ts":123}')).toEqual({
            type: "ping",
            ts: 123,
        });
        expect(
            JSON.parse(lbank.subscribeFrame(["BTC_USDT"], "s1")).tps,
        ).toEqual([{ t: "tick", ch: "spot", p: { pairs: ["BTC_USDT"] } }]);
    });
});
