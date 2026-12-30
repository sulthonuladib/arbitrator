import { describe, expect, test } from "bun:test";

import { Value } from "typebox/value";

import {
    channelForPair,
    IndodaxDepthSchema,
    indodaxRestBook,
    parseBookPush,
} from "./indodax";

/** A push as Indodax sends it (captured, trimmed to one level a side). */
const push = (ask: string, bid: string) =>
    JSON.parse(
        `{"result":{"channel":"market:order-book-btcidr","data":{"data":{"pair":"btcidr","ask":${ask},"bid":${bid}},"offset":1}}}`,
    );

const ASK = `[{"price":"898381000","btc_volume":"0.66384712","idr_volume":"596387640"}]`;
const BID = `[{"price":"898380000","btc_volume":"0.00036717","idr_volume":"329858"}]`;

describe("Indodax pushes", () => {
    test("reads prices with their Rupiah volume", () => {
        expect(parseBookPush(push(ASK, BID))).toEqual({
            channel: channelForPair("btcidr"),
            book: {
                asks: [[898381000, 596387640]],
                bids: [[898380000, 329858]],
            },
        });
    });

    test("a `null` side is an empty side, so its old price is cleared", () => {
        expect(parseBookPush(push("null", BID))?.book).toEqual({
            asks: [],
            bids: [[898380000, 329858]],
        });
        expect(parseBookPush(push(ASK, "null"))?.book.bids).toEqual([]);
    });

    test("skips a bad row and keeps the rest", () => {
        const rows = `[{"price":"1"},{"price":"2","idr_volume":"3"}]`;

        expect(parseBookPush(push(rows, BID))?.book.asks).toEqual([[2, 3]]);
    });

    test("ignores frames that are not a book", () => {
        expect(parseBookPush({ id: 1, result: {} })).toBeUndefined();
        expect(parseBookPush(push("{}", BID))).toBeUndefined();
    });
});

describe("Indodax REST books", () => {
    test("coin amounts become Rupiah, like the socket's", () => {
        const depth = Value.Parse(
            IndodaxDepthSchema,
            JSON.parse(
                `{"buy":[["898380000","0.00036717"]],"sell":[["898381000","0.66384712"]]}`,
            ),
        );

        const book = indodaxRestBook(depth);

        expect(book.asks[0]?.[0]).toBe(898381000);
        expect(Math.round(book.asks[0]?.[1] ?? 0)).toBeCloseTo(596387640, -2);
        expect(Math.round(book.bids[0]?.[1] ?? 0)).toBeCloseTo(329858, -2);
    });

    test("an error answer is not a book", () => {
        expect(Value.Check(IndodaxDepthSchema, { error: "invalid_pair" })).toBe(
            false,
        );
    });
});
