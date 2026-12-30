import { afterEach, beforeEach, describe, expect, jest, test } from "bun:test";

import { LatestSender, SEND_INTERVAL_MS } from "./latest-sender";
import type { OrderbookUpdate } from "./protocol";

const START = 1_000_000;

let published: Array<{ at: number; ask: number | undefined }> = [];
let sender: LatestSender;

/** A one-level book whose ask price identifies it. */
const book = (ask: number): OrderbookUpdate => ({
    cmcId: 1,
    asks: [[ask, 1]],
    bids: [],
});

beforeEach(() => {
    jest.useFakeTimers({ now: START });
    published = [];
    sender = new LatestSender({
        publish: (update) => {
            published.push({
                at: Date.now() - START,
                ask: update.asks[0]?.[0],
            });
        },
    });
});

afterEach(() => {
    sender.stop();
    jest.useRealTimers();
});

describe("LatestSender", () => {
    test("sends the first book at once", () => {
        sender.offer("BTC", () => book(1));

        expect(published).toEqual([{ at: 0, ask: 1 }]);
    });

    test("sends the last book of a burst when the interval ends", () => {
        sender.offer("BTC", () => book(1));
        jest.advanceTimersByTime(300);
        sender.offer("BTC", () => book(2));
        jest.advanceTimersByTime(300);
        sender.offer("BTC", () => book(3));

        // The market goes quiet here: no later push would replace book 1.
        jest.advanceTimersByTime(5000);

        expect(published.map((sent) => sent.ask)).toEqual([1, 3]);
        expect(published[1]?.at).toBeGreaterThanOrEqual(SEND_INTERVAL_MS);
        expect(published[1]?.at).toBeLessThanOrEqual(SEND_INTERVAL_MS + 100);
    });

    test("sends at most one book per interval under a constant stream", () => {
        for (let step = 0; step < 100; step += 1) {
            sender.offer("BTC", () => book(step));
            jest.advanceTimersByTime(100);
        }

        jest.advanceTimersByTime(2000);

        const gaps = published
            .slice(1)
            .map((sent, index) => sent.at - (published[index]?.at ?? 0));

        expect(Math.min(...gaps)).toBeGreaterThanOrEqual(SEND_INTERVAL_MS);
        expect(published.length).toBeGreaterThanOrEqual(10);
        expect(published.at(-1)?.ask).toBe(99);
    });

    test("reads a held book only when it is sent", () => {
        let reads = 0;
        let ask = 1;

        const read = () => {
            reads += 1;

            return book(ask);
        };

        sender.offer("BTC", read);

        for (ask = 2; ask < 50; ask += 1) sender.offer("BTC", read);
        expect(reads).toBe(1);

        jest.advanceTimersByTime(2000);
        expect(reads).toBe(2);
        expect(published.at(-1)?.ask).toBe(50);
    });

    test("limits each coin on its own", () => {
        sender.offer("BTC", () => book(1));
        sender.offer("ETH", () => book(2));

        expect(published.map((sent) => sent.ask)).toEqual([1, 2]);
    });

    test("an unusable book sends nothing and does not use up the interval", () => {
        sender.offer("BTC", () => undefined);
        jest.advanceTimersByTime(10);
        sender.offer("BTC", () => book(1));

        expect(published).toEqual([{ at: 10, ask: 1 }]);
    });

    test("a held book that became unusable is not sent", () => {
        let current: OrderbookUpdate | undefined = book(1);
        sender.offer("BTC", () => current);
        sender.offer("BTC", () => current);
        current = undefined;
        jest.advanceTimersByTime(5000);

        expect(published).toHaveLength(1);
    });

    test("a forgotten coin sends nothing, and starts fresh when it returns", () => {
        sender.offer("BTC", () => book(1));
        sender.offer("BTC", () => book(2));
        sender.forget("BTC");
        jest.advanceTimersByTime(500);
        expect(published).toHaveLength(1);

        sender.offer("BTC", () => book(3));
        expect(published.at(-1)).toEqual({ at: 500, ask: 3 });
    });

    test("stop drops held books", () => {
        sender.offer("BTC", () => book(1));
        sender.offer("BTC", () => book(2));
        sender.stop();
        jest.advanceTimersByTime(5000);

        expect(published).toHaveLength(1);
    });
});
