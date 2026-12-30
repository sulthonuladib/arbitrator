import { describe, expect, test } from "bun:test";

import { Value } from "typebox/value";

import {
    AsterDepthSchema,
    asterRestBook,
    parseAsterFrame,
    streamForSymbol,
} from "./aster";

describe("Aster frames", () => {
    test("reads a book push (captured, trimmed to one level a side)", () => {
        const frame = JSON.parse(
            `{"stream":"btcusdt@depth20","data":{"e":"depthUpdate","E":1798541043775,"T":1798541043700,"s":"BTCUSDT","U":8399679757,"u":8399679900,"pu":8399679740,"b":[["48389.45","1.23075"]],"a":[["48389.46","0.5"]]}}`,
        );

        expect(parseAsterFrame(frame)).toEqual({
            type: "book",
            stream: streamForSymbol("BTC"),
            book: { asks: [[48389.46, 0.5]], bids: [[48389.45, 1.23075]] },
        });
    });

    test("an empty side stays empty, so its old price is cleared", () => {
        const frame = JSON.parse(
            `{"stream":"openusdt@depth20","data":{"b":[["0.1","2"]],"a":[]}}`,
        );

        expect(parseAsterFrame(frame)).toMatchObject({
            book: { asks: [], bids: [[0.1, 2]] },
        });
    });

    test("tells acks from errors", () => {
        expect(parseAsterFrame({ id: 1, result: null })).toEqual({
            type: "ack",
            id: 1,
        });
        expect(
            parseAsterFrame({ code: 2, msg: "Invalid request", id: 1 }),
        ).toEqual({ type: "error", message: "2 Invalid request" });
        expect(parseAsterFrame({ hello: "world" })).toBeUndefined();
    });
});

describe("Aster REST books", () => {
    test("reads a depth snapshot", () => {
        expect(
            asterRestBook({
                bids: [["0.39171", "1132.95"]],
                asks: [["0.39175", "2724.07"]],
            }),
        ).toEqual({ asks: [[0.39175, 2724.07]], bids: [[0.39171, 1132.95]] });
    });

    test("an error answer is not a book", () => {
        expect(
            Value.Check(AsterDepthSchema, {
                code: -1121,
                msg: "Invalid symbol.",
            }),
        ).toBe(false);
    });
});
