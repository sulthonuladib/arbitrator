import { afterEach, beforeEach, describe, expect, jest, test } from "bun:test";

import type { BookSides } from "./protocol";
import { SilentBooks } from "./silent-books";

const INTERVAL_MS = 1000;
const REST_BOOK: BookSides = { asks: [[101, 1]], bids: [[99, 1]] };

type Request = {
    key: string;
    at: number;
    resolve: (book: BookSides) => void;
    reject: (error: Error) => void;
};

let requests: Request[] = [];
let books: string[] = [];
let logs: string[] = [];
let silent: SilentBooks;
let startedAt = 0;

/** Advance the clock one request interval at a time, settling promises. */
async function advance(ms: number): Promise<void> {
    for (let elapsed = 0; elapsed < ms; elapsed += INTERVAL_MS) {
        jest.advanceTimersByTime(INTERVAL_MS);
        await Promise.resolve();
        await Promise.resolve();
    }
}

beforeEach(() => {
    jest.useFakeTimers();
    startedAt = Date.now();
    requests = [];
    books = [];
    logs = [];
    silent = new SilentBooks({
        fetchBook: (key) =>
            new Promise((resolve, reject) => {
                requests.push({
                    key,
                    at: Date.now() - startedAt,
                    resolve,
                    reject,
                });
            }),
        onBook: (key) => books.push(key),
        requestIntervalMs: INTERVAL_MS,
        log: (message) => logs.push(message),
    });
});

afterEach(() => {
    jest.useRealTimers();
});

describe("SilentBooks", () => {
    test("fetches only the coins that stayed silent, after 10 s", async () => {
        silent.watch(["BTC", "QUIET"]);
        await advance(5000);
        silent.forget("BTC");
        await advance(4000);
        expect(requests).toHaveLength(0);

        await advance(3000);
        expect(requests.map((request) => request.key)).toEqual(["QUIET"]);

        requests[0]?.resolve(REST_BOOK);
        await advance(1000);
        expect(books).toEqual(["QUIET"]);

        // Once is enough: later changes are pushed.
        await advance(120_000);
        expect(requests).toHaveLength(1);
    });

    test("sends one request per interval", async () => {
        silent.watch(["A", "B", "C"]);
        await advance(15_000);

        const times = requests.map((request) => request.at);
        expect(requests.map((request) => request.key)).toEqual(["A", "B", "C"]);
        expect((times[1] ?? 0) - (times[0] ?? 0)).toBe(INTERVAL_MS);
        expect((times[2] ?? 0) - (times[1] ?? 0)).toBe(INTERVAL_MS);
    });

    test("a push during the request wins over the REST book", async () => {
        silent.watch(["BTC"]);
        await advance(11_000);
        expect(requests).toHaveLength(1);

        silent.forget("BTC");
        requests[0]?.resolve(REST_BOOK);
        await advance(1000);

        expect(books).toEqual([]);
    });

    test("a reconnect during the request makes its answer too old", async () => {
        silent.watch(["BTC"]);
        await advance(11_000);
        silent.watch(["BTC"]);
        requests[0]?.resolve(REST_BOOK);
        await advance(1000);
        expect(books).toEqual([]);

        await advance(11_000);
        expect(requests).toHaveLength(2);
    });

    test("retries a failed request, then gives up and logs it", async () => {
        silent.watch(["GONE"]);

        for (let attempt = 0; attempt < 3; attempt += 1) {
            await advance(31_000);
            requests.at(-1)?.reject(new Error("HTTP 400"));
        }

        await advance(120_000);
        expect(requests).toHaveLength(3);
        expect(books).toEqual([]);
        expect(logs).toEqual(["no REST book for silent GONE: HTTP 400"]);
    });
});
