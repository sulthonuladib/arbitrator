import { describe, expect, test } from "bun:test";

import { isCrossed, LocalOrderbook } from "./local-orderbook";

const pairs = (book: LocalOrderbook, depth = 10) => {
    const top = book.top(depth);

    return {
        bids: top.bids.map((level) => [level.price, level.size]),
        asks: top.asks.map((level) => [level.price, level.size]),
    };
};

describe("LocalOrderbook", () => {
    test("snapshot is sorted best first", () => {
        const book = new LocalOrderbook();
        book.replace(
            [
                ["99", "1"],
                ["100", "2"],
            ],
            [
                ["102", "1"],
                ["101", "3"],
            ],
        );
        expect(pairs(book)).toEqual({
            bids: [
                [100, 2],
                [99, 1],
            ],
            asks: [
                [101, 3],
                [102, 1],
            ],
        });
    });

    test("delta upserts, deletes size 0, and merges equal prices", () => {
        const book = new LocalOrderbook();
        book.replace([["100", "2"]], [["101", "3"]]);
        book.apply(
            [
                ["100.0", "5"],
                ["98", "1"],
            ],
            [
                ["101", "0"],
                ["103", "4"],
            ],
        );
        expect(pairs(book)).toEqual({
            bids: [
                [100, 5],
                [98, 1],
            ],
            asks: [[103, 4]],
        });
    });

    test("snapshot replaces the previous book entirely", () => {
        const book = new LocalOrderbook();
        book.replace([["100", "2"]], [["101", "3"]]);
        book.replace([["50", "1"]], [["51", "1"]]);
        expect(pairs(book)).toEqual({ bids: [[50, 1]], asks: [[51, 1]] });
    });

    test("trims levels beyond the exchange depth, keeping the best", () => {
        const book = new LocalOrderbook(2);
        book.replace(
            [
                ["100", "1"],
                ["99", "1"],
            ],
            [
                ["101", "1"],
                ["102", "1"],
            ],
        );
        book.apply([["100.5", "1"]], [["100.8", "1"]]);
        expect(pairs(book)).toEqual({
            bids: [
                [100.5, 1],
                [100, 1],
            ],
            asks: [
                [100.8, 1],
                [101, 1],
            ],
        });
    });

    test("ignores malformed rows", () => {
        const book = new LocalOrderbook();
        book.replace([["abc", "1"], ["100"]], [["101", "x"]]);
        expect(book.isEmpty).toBe(true);
    });

    test("clear frees both sides", () => {
        const book = new LocalOrderbook();
        book.replace([["100", "1"]], [["101", "1"]]);
        book.clear();
        expect(book.isEmpty).toBe(true);
    });
});

describe("isCrossed", () => {
    test("best bid at or above best ask", () => {
        const book = new LocalOrderbook();
        book.replace([["100", "1"]], [["101", "1"]]);
        expect(isCrossed(book.top(1))).toBe(false);
        book.apply([["101", "1"]], []);
        expect(isCrossed(book.top(1))).toBe(true);
    });

    test("a one-sided book is not crossed", () => {
        const book = new LocalOrderbook();
        book.replace([["100", "1"]], []);
        expect(isCrossed(book.top(1))).toBe(false);
    });
});
