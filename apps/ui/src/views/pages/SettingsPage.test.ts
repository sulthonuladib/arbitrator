import { describe, expect, test } from "bun:test";

import {
    exchangePairKey,
    formatRupiah,
    formatRupiahAmount,
    parseRupiahAmount,
} from "../../utils";

describe("Rupiah settings formatting", () => {
    test("formats the plain amount for display and edit", () => {
        expect(formatRupiahAmount(10_000_000)).toBe("10.000.000");
        expect(formatRupiah(10_000_000)).toBe("10.000.000 Rupiah");
    });

    test("parses formatted and plain input back to the raw integer", () => {
        expect(parseRupiahAmount("10.000.000")).toBe(10_000_000);
        expect(parseRupiahAmount("10,000,000")).toBe(10_000_000);
        expect(parseRupiahAmount("10000000")).toBe(10_000_000);
        expect(parseRupiahAmount("Rp 2.000.000")).toBe(2_000_000);
    });

    test("rejects empty, zero and non-numeric input", () => {
        expect(parseRupiahAmount("")).toBeUndefined();
        expect(parseRupiahAmount("abc")).toBeUndefined();
        expect(parseRupiahAmount("0")).toBeUndefined();
    });
});

describe("exchangePairKey", () => {
    test("is canonical regardless of argument order", () => {
        expect(exchangePairKey(2, 1)).toBe("1:2");
        expect(exchangePairKey(1, 2)).toBe("1:2");
        expect(exchangePairKey(10, 3)).toBe("3:10");
    });
});
