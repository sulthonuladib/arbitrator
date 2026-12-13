import { describe, expect, test } from "bun:test";

import { decodeFrame as decodeMobeeFrame } from "../mobee";
import { decodeFrame as decodePluangFrame } from "../pluang";
import { pairIdsFor, parseSummary, parseTickerAll } from "./indodax-wire";
import { decodeMiniTickers } from "./mobee-wire";
import { parseRead as parsePintu, pintuPair } from "./pintu-wire";
import { parsePrice, priceTopic } from "./pluang-wire";
import { parsePriceList, parseRead as parseReku } from "./reku-wire";
import {
    parseProducts,
    parseRead as parseToko,
    tokocryptoPair,
} from "./tokocrypto-wire";

// Live captures, 2026-12-13 (trimmed to a few entries).

describe("indodax ticker wire", () => {
    test("summary-24h rows -> [pair, last], several replies per read", () => {
        const read =
            '{"result":{"channel":"market:summary-24h","data":{"data":[["ucjlidr",1797095703,1949,1855,2088,1902,"84600347","43944.65692276"]],"offset":152017518}}}\n' +
            '{"result":{"channel":"market:summary-24h","data":{"data":[["aihidr",1797095708,481,448,507,493,"153923523","327310.35720766"],["snidr",1797095707,531,506,545,519,"81894714","156062.45362529"]],"offset":152017524}}}\n';
        expect(parseSummary(read)).toEqual([
            { pair: "ucjlidr", price: 1949 },
            { pair: "aihidr", price: 481 },
            { pair: "snidr", price: 531 },
        ]);
    });

    test("acks and other channels are ignored", () => {
        expect(
            parseSummary(
                '{"id":2,"result":{"recoverable":true,"epoch":"1633995795","offset":152017517}}\n',
            ),
        ).toEqual([]);
        expect(parseSummary("not json")).toEqual([]);
    });

    test("ticker_all keys lose the underscore; non-IDR skipped", () => {
        const prices = parseTickerAll({
            tickers: {
                btc_idr: { last: "885784000" },
                aave_idr: { last: "1610000" },
                eth_usdt: { last: "1463" },
            },
        });
        expect([...prices]).toEqual([
            ["btcidr", 885784000],
            ["aaveidr", 1610000],
        ]);
    });

    test("pair ids come from the orderbook table, with the ticker as alias", () => {
        expect(pairIdsFor(1, "BTC")).toEqual(["btcidr"]);
        // AAVE (7278) streams on its old id.
        expect(pairIdsFor(7278, "AAVE")).toEqual(["lendidr", "aaveidr"]);
        expect(pairIdsFor(999_999_999, "NEWCOIN")).toEqual(["newcoinidr"]);
    });
});

describe("mobee ticker wire", () => {
    const EVENT = Buffer.from(
        "EgVldmVudBoLbWluaV90aWNrZXIi7gIKVgoEUFVNUBIDSURSGgU0My40NiILLTAuMTE0OTE2MTEqBTQzLjUxMhExNzQxMzg1NTkyLjE1MzA1OToNNDAzNzMzNDMuMTcxMkIFNDIuNjZKBTQzLjU5Cl0KA0VUSBIDSURSGggyNzA0MDgyMiIJMS4zMDc3NTU3KggyNjY5MTc1OTISMTczNTExMTE0MC43NDQxOTc5Ogo2NC40ODEyOTk2QggyNjUwMjgxMEoIMjcyMTA2OTgKYwoDQlRDEgNJRFIaCTg4NTM4MDA4MCIKMi4xNjU5MDAzOSoJODY2NjEwMTY3MhMxODk1MDc4MDI5LjEyNTAzMTU2OgoyLjE2Mjc0MDM4Qgk4NTgzMzM1OTZKCTg5MDAwOTk0MApQCgNCVEMSBFVTRFQaBTQ3ODY0IgoxLjgzODI5Nzg3KgU0NzAwMDIPMTM2NjU4LjUxMTcyMjE4OgoyLjg4MjA1NDIzQgU0NjUyNUoFNDgxMjAqDAjRgvbYBhD6leSYAw==",
        "base64",
    );

    test("mini_ticker keeps IDR quotes only", () => {
        const frame = decodeMobeeFrame(EVENT);
        expect(frame?.type).toBe("event");
        if (frame?.type !== "event") return;
        expect(frame.topic).toBe("mini_ticker");
        expect([...decodeMiniTickers(frame.payload)]).toEqual([
            ["PUMP", 43.46],
            ["ETH", 27040822],
            ["BTC", 885380080],
        ]);
    });

    test("garbage payload yields nothing", () => {
        expect(decodeMiniTickers(new Uint8Array([0xff, 0xff])).size).toBe(0);
    });
});

describe("pintu ticker wire", () => {
    test("several pushes per read, `c` is last", () => {
        const read = parsePintu(
            '{"push":{"channel":"market_tickers","pub":{"data":{"timestamp":1797095763626,"method":"subscription","code":0,"channel":"market_tickers","data":{"symbol":"FWOG-IDR","o":"77.53","h":"81","l":"56.02","c":"80","v":"216023.400000001"}},"tags":{"dedup_key":"FWOG-IDR"}}}}\n' +
                '{"push":{"channel":"market_tickers","pub":{"data":{"timestamp":1797095763626,"method":"subscription","code":0,"channel":"market_tickers","data":{"symbol":"BTC-IDR","o":"863479000","h":"894171000","l":"858000000","c":"883372000","v":"2.2415179999998167"}},"tags":{"dedup_key":"BTC-IDR"}}}}',
        );
        expect([...read.prices]).toEqual([
            ["FWOG-IDR", 80],
            ["BTC-IDR", 883372000],
        ]);
        expect(read.ping).toBe(false);
    });

    test("`{}` is a ping; connect/subscribe replies are ignored", () => {
        expect(parsePintu("{}").ping).toBe(true);
        const read = parsePintu(
            '{"id":1,"connect":{"client":"672978da","ping":3,"pong":true}}\n{"id":2,"subscribe":{}}',
        );
        expect(read.prices.size).toBe(0);
        expect(read.ping).toBe(false);
    });

    test("pair naming matches the orderbook worker", () => {
        expect(pintuPair("btc")).toBe("BTC-IDR");
    });
});

describe("reku ticker wire", () => {
    test("market data push -> code + cl", () => {
        expect(
            parseReku(
                '[null,null,"market","data",{"bp":887510000,"c":"BTC","cl":884235000,"cp":2.16464471403813,"h":890570000,"i":1,"l":857740000,"mp":884235000,"n":"","o":0,"sp":880960000,"t":[],"u":0,"v":27127986430}]',
            ),
        ).toEqual({ type: "price", code: "BTC", price: 884235000 });
    });

    test("join reply", () => {
        expect(
            parseReku(
                '["1","1","market","phx_reply",{"status":"ok","response":{}}]',
            ),
        ).toEqual({ type: "join", ok: true });
    });

    test("/v2/price seed", () => {
        const prices = parsePriceList([
            { n: "Bitcoin", id: 1, cd: "BTC", c: 883470000 },
            { n: "Aave Token", id: 45, cd: "AAVE", c: 1610000 },
            { n: "Dead", id: 2, cd: "DEAD", c: 0 },
        ]);
        expect([...prices]).toEqual([
            ["BTC", 883470000],
            ["AAVE", 1610000],
        ]);
    });
});

describe("tokocrypto ticker wire", () => {
    test("legacy host relays global pairs; parse keeps every symbol", () => {
        const read = parseToko(
            '{"stream":"!miniTicker@arr","data":[{"e":"24hrMiniTicker","E":1797095762466,"s":"TKOIDR","c":"570.25","o":"580.89","h":"659.94","l":"570.25","v":"687011.50000000","q":"412773942.37"},{"e":"24hrMiniTicker","E":1797095762468,"s":"USDTIDR","c":"18467.00","o":"18444.00","h":"18470.00","l":"18435.00","v":"1290134.20000000","q":"23802145267.68"},{"e":"24hrMiniTicker","E":1797095762016,"s":"BTCUSDT","c":"47859.54000000","o":"46882.04000000","h":"48287.99000000","l":"46407.29000000","v":"17820.82237000","q":"844870292.13519570"}]}',
        );
        expect(read.type).toBe("prices");
        if (read.type !== "prices") return;
        expect(read.prices.get("TKOIDR")).toBe(570.25);
        expect(read.prices.get("USDTIDR")).toBe(18467);
    });

    test("new host frame and subscribe ack", () => {
        const read = parseToko(
            '{"stream":"!miniTicker@arr","data":[{"e":"24hrMiniTicker","E":1797095772089,"s":"DRXIDR","c":"22.70","o":"22.30","h":"23.20","l":"20.60","v":"8047475.00","q":"175052912.40000000"}]}',
        );
        expect(read.type === "prices" && [...read.prices]).toEqual([
            ["DRXIDR", 22.7],
        ]);
        expect(parseToko('{"id":1,"result":null}').type).toBe("other");
        expect(
            parseToko('{"error":{"code":2,"msg":"Invalid request"},"id":1}'),
        ).toEqual({ type: "error", message: "2 Invalid request" });
    });

    test("get-products seed keeps IDR markets", () => {
        const prices = parseProducts({
            data: [
                {
                    s: "ADA_IDR",
                    b: "ADA",
                    q: "IDR",
                    c: "2312.00",
                    st: "TRADING",
                },
                { s: "0G_USDC", b: "0G", q: "USDC", c: "1.2" },
            ],
        });
        expect([...prices]).toEqual([["ADAIDR", 2312]]);
    });

    test("pair naming; malformed tickers refused", () => {
        expect(tokocryptoPair("btc")).toBe("BTCIDR");
        expect(tokocryptoPair("BTC_IDR")).toBe("BTCIDR");
        expect(tokocryptoPair("BAD-ONE")).toBeUndefined();
    });
});

describe("pluang ticker wire", () => {
    test("asset_price push -> midPrice", () => {
        const frame = decodePluangFrame(
            '42["asset_price:crypto:BTC",{"currentPrice":{"buyBackPrice":878081670,"cryptocurrencyId":10000,"cryptocurrencySymbol":"BTC","midPrice":882005441,"midPriceByOrderBook":880902785,"sellPrice":883710033,"updatedAt":"2026-12-12T17:16:02+00:00"},"success":true}]',
        );
        expect(parsePrice(frame)).toEqual({
            topic: "asset_price:crypto:BTC",
            price: 882005441,
        });
        expect(priceTopic(" btc ")).toBe("asset_price:crypto:BTC");
    });

    test("other topics are not prices", () => {
        const frame = decodePluangFrame(
            '42["rateLimitExceeded",{"message":"Rate limit exceeded for feed type: crypto.price.","topic":"asset_price:crypto:FLOKI"}]',
        );
        expect(parsePrice(frame)).toBeUndefined();
    });
});
