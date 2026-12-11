import { describe, expect, it } from "bun:test";

import { multiplierFor } from "./multiplier";

describe("multiplierFor", () => {
    it("reads the batch size off a prefixed ticker", () => {
        expect(multiplierFor("1000SATS", "SATS")).toBe(1000);
        expect(multiplierFor("1000CHEEMS", "CHEEMS")).toBe(1000);
        expect(multiplierFor("1000CAT", "CAT")).toBe(1000);
        expect(multiplierFor("1MBABYDOGE", "BabyDoge")).toBe(1_000_000);
    });

    it("leaves tickers that are the coin itself alone", () => {
        expect(multiplierFor("BTC", "BTC")).toBe(1);
        expect(multiplierFor("MOG", "MOG")).toBe(1);
        expect(multiplierFor("1000SATS", "1000SATS")).toBe(1);
        expect(multiplierFor("1MBABYDOGE", "1MBABYDOGE")).toBe(1);
    });

    it("does not mistake a numeric coin name for a batch prefix", () => {
        // Digits at the front, but the rest is not the coin's symbol.
        expect(multiplierFor("1INCH", "1INCH")).toBe(1);
        expect(multiplierFor("10SET", "10SET")).toBe(1);
        expect(multiplierFor("67COIN", "67")).toBe(1);
        expect(multiplierFor("0G", "0G")).toBe(1);
        expect(multiplierFor("4EVER", "4EVER")).toBe(1);
        expect(multiplierFor("1000CAT", "DOG")).toBe(1);
    });

    it("is case and whitespace insensitive", () => {
        expect(multiplierFor(" 1000sats ", "sats")).toBe(1000);
        expect(multiplierFor("1mbabydoge", "BABYDOGE")).toBe(1_000_000);
    });
});
