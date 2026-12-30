import { describe, expect, test } from "bun:test";

import {
    bestPrices,
    decodeBestPrices,
    decodeBook,
    encodeBestPrices,
    encodeBook,
    type StoredBook,
} from "./book";

const book: StoredBook = {
    at: 1_798_503_637_008,
    asks: [
        [1.0009, 250.5],
        [1.001, 12],
    ],
    bids: [[0.00000005053, 1_000_000]],
};

describe("stored books", () => {
    test("a book round-trips, tiny prices included", () => {
        expect(decodeBook(encodeBook(book))).toEqual(book);
    });

    test("an empty side stays empty", () => {
        const empty = { ...book, asks: [] };

        expect(decodeBook(encodeBook(empty))).toEqual(empty);
        expect(bestPrices(empty)).toEqual({
            at: book.at,
            ask: 0,
            bid: 0.00000005053,
        });
    });

    test("a missing or malformed book is undefined", () => {
        expect(decodeBook(null)).toBeUndefined();
        expect(decodeBook("not json")).toBeUndefined();
        expect(decodeBook("{}")).toBeUndefined();
        expect(decodeBook("[1,[[1]],[]]")).toBeUndefined();
        expect(decodeBook('[1,[["1",2]],[]]')).toBeUndefined();
        expect(decodeBook("[1,[]]")).toBeUndefined();
    });

    test("best prices round-trip and reject malformed values", () => {
        const best = bestPrices(book);

        expect(decodeBestPrices(encodeBestPrices(best))).toEqual(best);
        expect(decodeBestPrices(null)).toBeUndefined();
        expect(decodeBestPrices("1,2")).toBeUndefined();
        expect(decodeBestPrices("1,,3")).toBeUndefined();
        expect(decodeBestPrices("1,NaN,3")).toBeUndefined();
    });
});
