import { afterEach, beforeEach, describe, expect, jest, test } from "bun:test";

import { BookOutbox, type PublishedBook } from "./book-outbox";
import type { OrderbookUpdate } from "./protocol";

const book = (cmcId: number, price: number): OrderbookUpdate => ({
    cmcId,
    asks: [[price, 1]],
    bids: [],
});

let connected = true;
let sent: OrderbookUpdate[] = [];
let reports: PublishedBook[][] = [];
let outbox: BookOutbox;
let startedAt = 0;

beforeEach(() => {
    jest.useFakeTimers();
    startedAt = Date.now();
    connected = true;
    sent = [];
    reports = [];
    outbox = new BookOutbox({
        send(update) {
            if (connected) sent.push(update);

            return connected;
        },
        report: (books) => reports.push(books),
    });
});

afterEach(() => {
    jest.useRealTimers();
});

describe("BookOutbox", () => {
    test("reports each coin's newest book once", () => {
        outbox.publish(book(1, 10));
        jest.advanceTimersByTime(500);
        outbox.publish(book(1, 11));
        outbox.publish(book(2, 20));
        outbox.flush();
        outbox.flush();

        expect(reports).toEqual([
            [
                { cmcId: 1, at: startedAt + 500 },
                { cmcId: 2, at: startedAt + 500 },
            ],
        ]);
    });

    test("a dropped book counts as published and is sent again", () => {
        connected = false;
        outbox.publish(book(1, 10));
        outbox.publish(book(1, 11));
        outbox.flush();
        expect(sent).toEqual([]);
        expect(reports).toHaveLength(1);

        connected = true;
        outbox.flush();
        outbox.flush();
        expect(sent).toEqual([book(1, 11)]);
    });

    test("a newer book replaces a dropped one", () => {
        connected = false;
        outbox.publish(book(1, 10));
        connected = true;
        outbox.publish(book(1, 11));
        outbox.flush();

        expect(sent).toEqual([book(1, 11)]);
    });

    test("a stalled coin is neither reported nor sent again", () => {
        connected = false;
        outbox.publish(book(1, 10));
        outbox.forget([1]);
        connected = true;
        outbox.flush();

        expect(sent).toEqual([]);
        expect(reports).toEqual([]);
    });

    test("a book from a lost connection is not sent later", () => {
        connected = false;
        outbox.publish(book(1, 10));
        outbox.flush();
        outbox.dropUnsent();
        connected = true;
        outbox.flush();

        expect(sent).toEqual([]);
    });
});
