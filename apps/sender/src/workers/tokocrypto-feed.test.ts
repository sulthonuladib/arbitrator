import { describe, expect, test } from "bun:test";

import type { Book, DepthDiff, Snapshot } from "./tokocrypto";
import { TokocryptoFeed } from "./tokocrypto-feed";

type FetchCall = {
    ticker: string;
    signal: AbortSignal;
    resolve: (snapshot: Snapshot) => void;
    reject: (error: Error) => void;
};

const snapshot = (
    lastUpdateId: number,
    bid?: number,
    ask?: number,
): Snapshot => ({
    lastUpdateId,
    bids: bid === undefined ? [] : [[bid, 1]],
    asks: ask === undefined ? [] : [[ask, 1]],
});

const diff = (previous: number, final: number, bid?: number): DepthDiff => ({
    first: previous + 1,
    final,
    previous,
    bids: bid === undefined ? [] : [[bid, 1]],
    asks: [],
});

const deferredFetcher = () => {
    const calls: FetchCall[] = [];

    const fetchSnapshot = (ticker: string, signal: AbortSignal) =>
        new Promise<Snapshot>((resolve, reject) => {
            calls.push({ ticker, signal, resolve, reject });
        });

    return { calls, fetchSnapshot };
};

const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

const publishedBooks = () => {
    const published: Array<{ cmcId: number; book: Book }> = [];

    const publish = (cmcId: number, book: Book) => {
        published.push({ cmcId, book });
    };

    return { published, publish };
};

const makeFeed = (
    fetchSnapshot: (ticker: string, signal: AbortSignal) => Promise<Snapshot>,
    concurrency = 4,
) =>
    new TokocryptoFeed({
        fetchSnapshot,
        now: () => 1_000_000,
        concurrency,
        log: () => {},
    });

describe("tokocrypto feed seeding", () => {
    test("seeds a quiet subscribed book from REST with only one host connected", async () => {
        const { calls, fetchSnapshot } = deferredFetcher();
        const feed = makeFeed(fetchSnapshot);
        feed.setHostConnected("diff", true);
        feed.subscribe([{ ticker: "NEW", cmcId: 7 }]);
        expect(calls).toHaveLength(1);

        calls[0]!.resolve(snapshot(1, 30, 31));
        await settle();
        const { published, publish } = publishedBooks();
        feed.flush(publish);
        expect(published).toHaveLength(1);
        expect(published[0]!.book.bids[0]![0]).toBe(30);
    });

    test("an empty REST seed does not publish a book", async () => {
        const { calls, fetchSnapshot } = deferredFetcher();
        const feed = makeFeed(fetchSnapshot);
        feed.setHostConnected("snapshot", true);
        feed.subscribe([{ ticker: "GONE", cmcId: 2 }]);
        calls[0]!.resolve(snapshot(1));
        await settle();

        const { published, publish } = publishedBooks();
        feed.flush(publish);
        expect(published).toHaveLength(0);
    });

    test("disconnect drops the book and reconnect reseeds immediately", async () => {
        const { calls, fetchSnapshot } = deferredFetcher();
        const feed = makeFeed(fetchSnapshot);
        feed.setHostConnected("snapshot", true);
        feed.setHostConnected("diff", true);
        feed.subscribe([{ ticker: "QUIET", cmcId: 3 }]);
        calls[0]!.resolve(snapshot(1, 5, 6));
        await settle();

        const { published, publish } = publishedBooks();
        feed.flush(publish);
        expect(published).toHaveLength(1);

        feed.setHostConnected("snapshot", false);
        feed.setHostConnected("diff", false);
        feed.flush(publish);
        expect(calls).toHaveLength(1);
        expect(published).toHaveLength(1);

        feed.setHostConnected("snapshot", true);
        expect(calls).toHaveLength(2);
        calls[1]!.resolve(snapshot(2, 7, 8));
        await settle();
        feed.flush(publish);
        expect(published).toHaveLength(2);
        expect(published[1]!.book.bids[0]![0]).toBe(7);
    });

    test("a ticker keeps using its known diff host when the other disconnects", async () => {
        const { calls, fetchSnapshot } = deferredFetcher();
        const feed = makeFeed(fetchSnapshot);
        feed.setHostConnected("snapshot", true);
        feed.setHostConnected("diff", true);
        feed.subscribe([{ ticker: "VELO", cmcId: 4 }]);
        calls[0]!.resolve(snapshot(100, 10, 11));
        await settle();

        feed.handleDiff("VELO", diff(100, 101, 12));
        expect(calls).toHaveLength(2);
        calls[1]!.resolve(snapshot(100, 10, 11));
        await settle();

        const { published, publish } = publishedBooks();
        feed.flush(publish);
        expect(published).toHaveLength(1);
        expect(published[0]!.book.bids[0]![0]).toBe(12);

        feed.setHostConnected("snapshot", false);
        feed.handleDiff("VELO", diff(101, 102, 13));
        feed.flush(publish);
        expect(published).toHaveLength(2);
        expect(published[1]!.book.bids[0]![0]).toBe(13);
    });

    test("unsubscribe purges queued and in-flight REST work", async () => {
        const { calls, fetchSnapshot } = deferredFetcher();
        const feed = makeFeed(fetchSnapshot, 1);
        feed.setHostConnected("snapshot", true);
        feed.setHostConnected("diff", true);
        feed.subscribe([
            { ticker: "A", cmcId: 1 },
            { ticker: "B", cmcId: 2 },
        ]);
        expect(calls).toHaveLength(1);

        feed.unsubscribe(["B"]);
        calls[0]!.resolve(snapshot(1, 10, 11));
        await settle();
        expect(calls).toHaveLength(1);

        const { published, publish } = publishedBooks();
        feed.flush(publish);
        expect(published).toHaveLength(1);

        feed.subscribe([{ ticker: "C", cmcId: 3 }]);
        expect(calls).toHaveLength(2);
        const oldSignal = calls[1]!.signal;
        feed.unsubscribe(["C"]);
        expect(oldSignal.aborted).toBe(true);

        feed.subscribe([{ ticker: "C", cmcId: 3 }]);
        expect(calls).toHaveLength(3);

        // The aborted request resolving late must not overwrite the new state.
        calls[1]!.resolve(snapshot(1, 100, 101));
        await settle();
        const next = publishedBooks();
        feed.flush(next.publish);
        expect(next.published).toHaveLength(0);

        calls[2]!.resolve(snapshot(1, 20, 21));
        await settle();
        feed.flush(next.publish);
        expect(next.published).toHaveLength(1);
        expect(next.published[0]!.book.bids[0]![0]).toBe(20);
    });

    test("a live frame beats an older in-flight REST seed", async () => {
        const { calls, fetchSnapshot } = deferredFetcher();
        const feed = makeFeed(fetchSnapshot);
        feed.setHostConnected("snapshot", true);
        feed.setHostConnected("diff", true);
        feed.subscribe([{ ticker: "BTC", cmcId: 5 }]);
        expect(calls).toHaveLength(1);

        feed.handleSnapshot("BTC", {
            bids: [[500, 500]],
            asks: [[501, 501]],
        });
        calls[0]!.resolve(snapshot(1, 10, 11));
        await settle();

        const { published, publish } = publishedBooks();
        feed.flush(publish);
        expect(published).toHaveLength(1);
        expect(published[0]!.book.bids[0]![0]).toBe(500);
    });

    test("a diff chain break reseeds from REST and the next diff applies", async () => {
        const { calls, fetchSnapshot } = deferredFetcher();
        const feed = makeFeed(fetchSnapshot);
        feed.setHostConnected("snapshot", true);
        feed.setHostConnected("diff", true);
        feed.subscribe([{ ticker: "VELO", cmcId: 6 }]);
        calls[0]!.resolve(snapshot(100, 10, 11));
        await settle();

        const { published, publish } = publishedBooks();
        feed.flush(publish);
        expect(published).toHaveLength(1);

        // The first diff creates the diff book and asks REST for its seed.
        feed.handleDiff("VELO", diff(100, 105, 12));
        expect(calls).toHaveLength(2);
        calls[1]!.resolve(snapshot(104, 10, 11));
        await settle();
        feed.flush(publish);
        expect(published).toHaveLength(2);
        expect(published[1]!.book.bids[0]![0]).toBe(12);

        // A gap drops the diff book; the next diff buffers and reseeds.
        feed.handleDiff("VELO", diff(999, 1000, 13));
        feed.handleDiff("VELO", diff(1000, 1001, 14));
        expect(calls).toHaveLength(3);
        calls[2]!.resolve(snapshot(1000, 13, 14));
        await settle();
        feed.flush(publish);
        expect(published).toHaveLength(3);
        expect(published[2]!.book.bids[0]![0]).toBe(14);

        feed.handleDiff("VELO", diff(1001, 1002, 15));
        feed.flush(publish);
        expect(published).toHaveLength(4);
        expect(published[3]!.book.bids[0]![0]).toBe(15);
    });
});

describe("tokocrypto feed stalled coins", () => {
    function setup() {
        const { calls, fetchSnapshot } = deferredFetcher();
        const stalled: number[] = [];

        const feed = new TokocryptoFeed({
            fetchSnapshot,
            now: () => 1_000_000,
            onStalled: (cmcId) => stalled.push(cmcId),
        });

        const { published, publish } = publishedBooks();

        return { feed, calls, stalled, published, publish };
    }

    const book: Book = { bids: [[500, 500]], asks: [[501, 501]] };

    test("only the coins of the host that dropped are stalled", () => {
        const { feed, stalled } = setup();
        feed.setHostConnected("snapshot", true);
        feed.setHostConnected("diff", true);
        feed.subscribe([
            { ticker: "OLD", cmcId: 1 },
            { ticker: "NEW", cmcId: 2 },
        ]);
        feed.handleSnapshot("OLD", book, "snapshot");
        feed.handleSnapshot("NEW", book, "diff");

        feed.setHostConnected("snapshot", false);
        // The SDK reports every retry; that is not news.
        feed.setHostConnected("snapshot", false);
        expect(stalled).toEqual([1]);
    });

    test("a coin that may be on the dead host is not trusted", async () => {
        const { feed, calls, stalled, published, publish } = setup();
        feed.setHostConnected("diff", true);
        feed.subscribe([{ ticker: "QUIET", cmcId: 3 }]);
        calls[0]!.resolve(snapshot(1, 5, 6));
        await settle();
        feed.flush(publish);
        expect(published).toHaveLength(1);
        expect(stalled).toEqual([3]);

        // With both hosts up its book is fetched again, and then it counts.
        feed.setHostConnected("snapshot", true);
        expect(calls).toHaveLength(2);
        calls[1]!.resolve(snapshot(2, 7, 8));
        await settle();
        feed.flush(publish);
        expect(published).toHaveLength(2);
        expect(stalled).toEqual([3]);

        feed.setHostConnected("snapshot", false);
        expect(stalled).toEqual([3, 3]);
    });

    test("a broken diff chain stalls the coin until it is reseeded", async () => {
        const { feed, calls, stalled } = setup();
        feed.setHostConnected("snapshot", true);
        feed.setHostConnected("diff", true);
        feed.subscribe([{ ticker: "VELO", cmcId: 6 }]);
        calls[0]!.resolve(snapshot(100, 10, 11));
        await settle();
        feed.handleDiff("VELO", diff(100, 101, 12));
        calls[1]!.resolve(snapshot(100, 10, 11));
        await settle();
        expect(stalled).toEqual([]);

        feed.handleDiff("VELO", diff(999, 1000, 13));
        expect(stalled).toEqual([6]);
    });
});
