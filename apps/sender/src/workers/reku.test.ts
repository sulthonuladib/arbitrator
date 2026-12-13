import { describe, expect, test } from "bun:test";

import { Value } from "typebox/value";

import {
    bookFromPush,
    orderTopic,
    parseBook,
    parseCoinIds,
    parseFrame,
    RekuBookSchema,
    restSymbol,
} from "./reku";

// Trimmed live captures (2026-12-01).
const REST_BTC = {
    b: [
        [7086000, "1123470000", 0.0063072445192128],
        [1997670, "1123170000", 0.0017785998557654],
    ],
    s: [
        [109243790, "1124740000", 0.097128038480004],
        [179491520, "1124880000", 0.1595650380485],
    ],
};

const PUSH_BTC =
    '[null,null,"order:1","data",{"bs":{"b":[[47635000,"1120430000",0.04251493]],"s":[[11477400,"1125080000",0.010201407899883]]}}]';

describe("reku", () => {
    test("levels become [price, idr_notional]", () => {
        expect(parseBook(REST_BTC)).toEqual({
            asks: [
                [1124740000, 109243790],
                [1124880000, 179491520],
            ],
            bids: [
                [1123470000, 7086000],
                [1123170000, 1997670],
            ],
        });
    });

    test("unknown symbol body is not a book", () => {
        expect(parseBook({ b: null, s: null })).toBeUndefined();
        // Not a book body at all: rejected at the fetch.
        expect(Value.Check(RekuBookSchema, null)).toBe(false);
    });

    test("drops malformed and non-positive levels", () => {
        expect(
            parseBook({
                b: [
                    [0, "100", 0],
                    ["x", "100", 1],
                    [500, "100", 5],
                ],
                s: null,
            }),
        ).toEqual({ asks: [], bids: [[100, 500]] });
    });

    test("websocket push carries the same book under `bs`", () => {
        const frame = parseFrame(PUSH_BTC);
        expect(frame?.[2]).toBe("order:1");
        expect(frame?.[3]).toBe("data");

        if (!frame) throw new Error("live push must parse");
        expect(bookFromPush(frame)).toEqual({
            asks: [[1125080000, 11477400]],
            bids: [[1120430000, 47635000]],
        });
    });

    test("reply frames parse; garbage does not", () => {
        expect(
            parseFrame(
                '["4","4","order:1","phx_reply",{"status":"ok","response":{}}]',
            ),
        ).toEqual([
            "4",
            "4",
            "order:1",
            "phx_reply",
            { status: "ok", response: {} },
        ]);
        expect(parseFrame("not json")).toBeUndefined();
        expect(parseFrame('{"a":1}')).toBeUndefined();
    });

    test("coin id table keys by upper-case ticker", () => {
        const ids = parseCoinIds([
            { n: "Bitcoin", id: 1, cd: "BTC" },
            { n: "Aave Token", id: 45, cd: "aave" },
            { n: "broken" },
        ]);

        expect([...ids]).toEqual([
            ["BTC", 1],
            ["AAVE", 45],
        ]);
    });

    test("topic and REST symbol", () => {
        expect(orderTopic(1)).toBe("order:1");
        expect(restSymbol("btc")).toBe("BTC_IDR");
    });
});
