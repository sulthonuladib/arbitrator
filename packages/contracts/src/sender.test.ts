import { describe, expect, test } from "bun:test";

import { decodeStartedExchanges } from "./sender";

describe("started exchanges", () => {
    test("reads a saved list", () => {
        expect(decodeStartedExchanges('["binance","gate"]')).toEqual([
            "binance",
            "gate",
        ]);
    });

    test("is empty when nothing usable was saved", () => {
        expect(decodeStartedExchanges(null)).toEqual([]);
        expect(decodeStartedExchanges("binance")).toEqual([]);
        expect(decodeStartedExchanges('{"binance":true}')).toEqual([]);
        expect(decodeStartedExchanges("[1]")).toEqual([]);
    });
});
