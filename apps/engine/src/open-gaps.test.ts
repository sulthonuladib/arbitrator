import { describe, expect, test } from "bun:test";

import { OpenGaps } from "./open-gaps";

describe("OpenGaps", () => {
    test("counts from when the gap opened", () => {
        const gaps = new OpenGaps();

        expect(gaps.seen("a", 1000)).toBe(1000);
        expect(gaps.seen("a", 2000)).toBe(1000);
        expect(gaps.seen("b", 2000)).toBe(2000);
    });

    test("a short break does not start it over, a long one does", () => {
        const gaps = new OpenGaps();
        gaps.seen("a", 1000);

        expect(gaps.seen("a", 6000)).toBe(1000);
        expect(gaps.seen("a", 11_001)).toBe(11_001);
    });

    test("sweep forgets only the closed ones", () => {
        const gaps = new OpenGaps();
        gaps.seen("a", 1000);
        gaps.seen("b", 5000);
        gaps.sweep(6500);

        expect(gaps.size).toBe(1);
        expect(gaps.seen("b", 6500)).toBe(5000);
    });

    test("a restored gap keeps its time", () => {
        const gaps = new OpenGaps();
        gaps.seen("a", 9000, 500);

        expect(gaps.seen("a", 10_000)).toBe(500);
    });
});
