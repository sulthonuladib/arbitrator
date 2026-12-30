import { describe, expect, test } from "bun:test";

import type { WorkerEvent, WorkerState } from "@arbitrator/contracts";

import { WorkerBooks } from "./worker-books";

const HELD = [{ cmcId: 1 }, { cmcId: 2 }];
const MINUTE = 60_000;

const state = (value: WorkerState, partial = false): WorkerEvent => ({
    type: "state",
    threadId: "x",
    exchange: "x",
    state: value,
    partial,
});

const published = (cmcId: number, at: number): WorkerEvent => ({
    type: "published",
    books: [{ cmcId, at }],
});

function setup() {
    const books = new WorkerBooks();

    const handle = (event: WorkerEvent, now: number) =>
        books.handle(event, HELD, now);

    return { books, handle };
}

describe("WorkerBooks", () => {
    test("a coin has no book until one is published", () => {
        const { books, handle } = setup();
        handle(state("connected"), 0);
        expect(books.list()).toEqual([]);

        handle(published(1, 100), 100);
        expect(books.list()).toEqual([{ cmcId: 1, at: 100 }]);
    });

    test("a short reconnect keeps the books, a long one does not", () => {
        const { books, handle } = setup();
        handle(state("connected"), 0);
        handle(published(1, 100), 100);

        handle(state("closed"), 1000);
        handle(state("reconnecting"), 1000);
        expect(books.list()).toEqual([]);
        handle(state("connected"), 4000);
        expect(books.list()).toEqual([{ cmcId: 1, at: 100 }]);

        handle(state("closed"), 5000);
        handle(state("connected"), 5000 + MINUTE);
        expect(books.list()).toEqual([]);
        handle(published(1, 6000 + MINUTE), 6000 + MINUTE);
        expect(books.list()).toEqual([{ cmcId: 1, at: 6000 + MINUTE }]);
    });

    test("a stalled coin is out until its next book, the others stay", () => {
        const { books, handle } = setup();
        handle(state("connected"), 0);
        handle(published(1, 100), 100);
        handle(published(2, 100), 100);

        handle({ type: "stalled", cmcIds: [1] }, 200);
        expect(books.list()).toEqual([{ cmcId: 2, at: 100 }]);

        handle(published(1, 300), 300);
        expect(books.list()).toHaveLength(2);
    });

    test("one dead socket does not take the other sockets' coins down", () => {
        const { books, handle } = setup();
        handle(state("connected"), 0);
        handle(published(1, 100), 100);
        handle(published(2, 100), 100);

        // Repeated on every retry of the dead socket.
        handle({ type: "stalled", cmcIds: [1] }, 200);
        handle(state("reconnecting", true), 200);
        handle(state("reconnecting", true), 2 * MINUTE);
        expect(books.list()).toEqual([{ cmcId: 2, at: 100 }]);

        handle(state("reconnecting"), 3 * MINUTE);
        expect(books.list()).toEqual([]);
    });

    test("ignores a late report about a coin that was unassigned", () => {
        const { books, handle } = setup();
        handle(state("connected"), 0);
        handle(published(3, 100), 100);

        expect(books.list()).toEqual([]);
    });
});
