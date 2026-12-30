import { afterEach, beforeEach, describe, expect, jest, test } from "bun:test";

import { IdleWatch } from "./idle-watch";

let idle = 0;
let watch: IdleWatch;

beforeEach(() => {
    jest.useFakeTimers();
    idle = 0;
    watch = new IdleWatch(20_000, () => {
        idle += 1;
    });
});

afterEach(() => {
    watch.stop();
    jest.useRealTimers();
});

describe("IdleWatch", () => {
    test("stays quiet while frames arrive", () => {
        watch.start();

        for (let second = 0; second < 120; second += 5) {
            jest.advanceTimersByTime(5000);
            watch.touch();
        }

        expect(idle).toBe(0);
    });

    test("reports one silence once, at the timeout", () => {
        watch.start();
        jest.advanceTimersByTime(19_000);
        expect(idle).toBe(0);

        jest.advanceTimersByTime(6000);
        expect(idle).toBe(1);

        jest.advanceTimersByTime(10_000);
        expect(idle).toBe(1);
    });

    test("a stopped watch reports nothing", () => {
        watch.start();
        watch.stop();
        jest.advanceTimersByTime(60_000);

        expect(idle).toBe(0);
    });

    test("a new connection starts counting from zero", () => {
        watch.start();
        jest.advanceTimersByTime(18_000);
        watch.start();
        jest.advanceTimersByTime(18_000);

        expect(idle).toBe(0);
    });
});
