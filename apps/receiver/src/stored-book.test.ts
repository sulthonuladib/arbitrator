import { describe, expect, test } from "bun:test";

import type { NormalizedOrderbookEvent } from "@arbitrator/contracts";

import { toStoredBook } from "./stored-book";

const event = (
    asks: NormalizedOrderbookEvent["asks"],
    bids: NormalizedOrderbookEvent["bids"],
): NormalizedOrderbookEvent => ({ exchange: "any", cmcId: 1, asks, bids });

describe("toStoredBook", () => {
    test("a USDT book is kept as it is", () => {
        const book = toStoredBook(event([[2, 10]], [[1.9, 5]]), {
            idrQuoted: false,
            multiplier: 1,
            at: 7,
        });

        expect(book).toEqual({ at: 7, asks: [[2, 10]], bids: [[1.9, 5]] });
    });

    test("a Rupiah book's worth becomes coins", () => {
        const book = toStoredBook(event([[20_000, 1_000_000]], []), {
            idrQuoted: true,
            multiplier: 1,
            at: 7,
        });

        expect(book.asks).toEqual([[20_000, 50]]);
        expect(book.bids).toEqual([]);
    });

    test("a price per 1000 becomes a price per coin, worth the same", () => {
        const usdt = toStoredBook(event([[0.5, 200]], []), {
            idrQuoted: false,
            multiplier: 1000,
            at: 7,
        });

        const rupiah = toStoredBook(event([[9000, 1_800_000]], []), {
            idrQuoted: true,
            multiplier: 1000,
            at: 7,
        });

        expect(usdt.asks).toEqual([[0.0005, 200_000]]);
        expect(rupiah.asks).toEqual([[9, 200_000]]);
    });

    test("levels that cannot be traded are dropped", () => {
        const book = toStoredBook(
            event(
                [
                    [0, 5],
                    [1, 0],
                    [2, 3],
                ],
                [
                    [Number.POSITIVE_INFINITY, 1],
                    [1, -1],
                ],
            ),
            { idrQuoted: false, multiplier: 1, at: 7 },
        );

        expect(book.asks).toEqual([[2, 3]]);
        expect(book.bids).toEqual([]);
    });

    test("the published book is not changed", () => {
        const source = event([[9000, 1_800_000]], [[8000, 800_000]]);
        const before = structuredClone(source);

        toStoredBook(source, { idrQuoted: true, multiplier: 1000, at: 7 });

        expect(source).toEqual(before);
    });
});
