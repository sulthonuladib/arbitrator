import { afterEach, beforeEach, describe, expect, jest, test } from "bun:test";

import { ResyncQueue } from "./resync-queue";

const SECOND = 1000;
const HOUR = 3600 * SECOND;

let batches: Array<{ at: number; keys: string[] }> = [];
let queue: ResyncQueue;
let startedAt = 0;

beforeEach(() => {
    jest.useFakeTimers();
    startedAt = Date.now();
    batches = [];
    queue = new ResyncQueue({
        onBatch: (keys) => batches.push({ at: Date.now() - startedAt, keys }),
        log: () => {},
    });
});

afterEach(() => {
    jest.useRealTimers();
});

const sentFor = (key: string) =>
    batches.filter((batch) => batch.keys.includes(key));

describe("ResyncQueue", () => {
    test("coins that break together share one batch after a second", () => {
        queue.add("A");
        jest.advanceTimersByTime(400);
        queue.add("B");
        jest.advanceTimersByTime(600);

        expect(batches).toEqual([{ at: SECOND, keys: ["A", "B"] }]);
        expect(queue.has("A")).toBe(false);
    });

    test("a coin that keeps breaking does not delay another one", () => {
        for (let elapsed = 0; elapsed < 60; elapsed += 2) {
            queue.add("BAD");
            jest.advanceTimersByTime(2 * SECOND);
        }

        // Its own budget is used up, and it is still waiting.
        expect(sentFor("BAD")).toHaveLength(3);
        expect(queue.has("BAD")).toBe(true);

        queue.add("GOOD");
        jest.advanceTimersByTime(SECOND);
        expect(batches.at(-1)).toEqual({ at: 61 * SECOND, keys: ["GOOD"] });

        // It is not given up either.
        jest.advanceTimersByTime(180 * SECOND);
        expect(sentFor("BAD")).toHaveLength(4);
    });

    test("stays under the exchanges' limit when every coin keeps breaking", () => {
        for (let elapsed = 0; elapsed < HOUR; elapsed += SECOND) {
            // Different coins each second, so they never share a batch.
            queue.add(`COIN${(elapsed / SECOND) % 50}`);
            jest.advanceTimersByTime(SECOND);
        }

        // An unsubscribe and a subscribe each; Bitget allows 240 an hour.
        expect(batches.length).toBeGreaterThan(60);
        expect(batches.length * 2).toBeLessThan(200);
    });

    test("a cancelled or closed resync is not sent", () => {
        queue.add("A");
        queue.cancel("A");
        jest.advanceTimersByTime(5 * SECOND);
        queue.add("B");
        queue.reset();
        jest.advanceTimersByTime(5 * SECOND);

        expect(batches).toEqual([]);
    });

    test("a new connection starts with full budgets", () => {
        for (let round = 0; round < 5; round += 1) {
            queue.add("A");
            jest.advanceTimersByTime(SECOND);
        }

        expect(batches).toHaveLength(3);
        queue.reset();
        queue.add("A");
        jest.advanceTimersByTime(SECOND);
        expect(batches).toHaveLength(4);
    });
});
