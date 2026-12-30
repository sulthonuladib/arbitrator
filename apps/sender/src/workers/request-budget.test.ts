import { afterEach, beforeEach, describe, expect, jest, test } from "bun:test";

import { RequestBudget } from "./request-budget";

const MINUTE = 60_000;

beforeEach(() => {
    jest.useFakeTimers();
});

afterEach(() => {
    jest.useRealTimers();
});

describe("RequestBudget", () => {
    test("allows a burst, then says how long to wait", () => {
        const budget = new RequestBudget(2, MINUTE);

        expect(budget.take()).toBe(0);
        expect(budget.take()).toBe(0);
        expect(budget.take()).toBe(MINUTE);

        jest.advanceTimersByTime(45_000);
        expect(budget.take()).toBe(15_000);

        jest.advanceTimersByTime(15_000);
        expect(budget.take()).toBe(0);
        expect(budget.take()).toBe(MINUTE);
    });

    test("a quiet spell refills no more than the burst", () => {
        const budget = new RequestBudget(2, MINUTE);
        jest.advanceTimersByTime(MINUTE * 60);

        expect([budget.take(), budget.take(), budget.take()]).toEqual([
            0,
            0,
            MINUTE,
        ]);
    });

    test("constant demand for an hour stays within burst + one a minute", () => {
        const budget = new RequestBudget(5, MINUTE);
        let sent = 0;

        for (let second = 0; second < 3600; second += 1) {
            if (budget.take() === 0) sent += 1;
            jest.advanceTimersByTime(1000);
        }

        // Each batch is an unsubscribe and a subscribe; Bitget allows 240
        // requests an hour on a connection, OKX 480.
        expect(sent).toBeLessThanOrEqual(65);
        expect(sent * 2).toBeLessThan(240);
    });

    test("reset gives the full burst back", () => {
        const budget = new RequestBudget(1, MINUTE);
        budget.take();
        budget.reset();

        expect(budget.take()).toBe(0);
    });
});
