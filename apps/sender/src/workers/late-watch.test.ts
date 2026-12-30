import { afterEach, beforeEach, describe, expect, jest, test } from "bun:test";

import { LateWatch } from "./late-watch";

let pings: number[] = [];
let late: number[] = [];
let watch: LateWatch;

beforeEach(() => {
    jest.useFakeTimers();
    pings = [];
    late = [];
    watch = new LateWatch({
        pingIntervalMs: 2000,
        lateMs: 5000,
        ping: (ts) => pings.push(ts),
        onLate: (waitedMs) => late.push(waitedMs),
    });
});

afterEach(() => {
    watch.stop();
    jest.useRealTimers();
});

const answer = (): void => watch.pong(pings.at(-1) ?? 0);

describe("LateWatch", () => {
    test("pings at once and then on the interval while pongs arrive", () => {
        watch.start();
        expect(pings).toHaveLength(1);

        for (let second = 0; second < 10; second += 1) {
            answer();
            jest.advanceTimersByTime(1000);
        }

        expect(pings).toHaveLength(6);
        expect(late).toEqual([]);
    });

    test("a slow pong within the limit is not late, and sends no second ping", () => {
        watch.start();
        jest.advanceTimersByTime(4000);

        expect(watch.waiting).toBe(true);
        expect(pings).toHaveLength(1);
        answer();
        expect(watch.waiting).toBe(false);

        jest.advanceTimersByTime(1000);
        expect(pings).toHaveLength(2);
        expect(late).toEqual([]);
    });

    test("reports a late connection on every check until it answers", () => {
        watch.start();
        jest.advanceTimersByTime(7000);
        expect(late).toEqual([5000, 6000, 7000]);

        answer();
        jest.advanceTimersByTime(1000);
        expect(late).toHaveLength(3);
    });

    test("a new connection starts over and ignores the old one's pong", () => {
        watch.start();
        const old = pings[0] ?? 0;
        jest.advanceTimersByTime(4000);
        watch.start();
        watch.pong(old);

        expect(watch.waiting).toBe(true);
        jest.advanceTimersByTime(4000);
        expect(late).toEqual([]);
    });

    test("a stopped watch neither pings nor reports", () => {
        watch.start();
        watch.stop();
        jest.advanceTimersByTime(60_000);

        expect(watch.waiting).toBe(false);
        expect(pings).toHaveLength(1);
        expect(late).toEqual([]);
    });
});
