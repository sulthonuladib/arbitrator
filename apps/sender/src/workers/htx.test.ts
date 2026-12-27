import { describe, expect, test } from "bun:test";
import { gzipSync } from "node:zlib";

import {
    decodeFrame,
    type HtxDelta,
    HtxFeed,
    type HtxSnapshot,
    isHtxRateLimitError,
    parseFrame,
    pongFrame,
    snapshotRequestFrame,
    subscribeFrame,
    topicForSymbol,
    unsubscribeFrame,
} from "./htx";

// Trimmed live captures from wss://api.huobi.pro/feed (2026-12-25).
const ACK_SUB_BTC =
    '{"id":"sub1","status":"ok","subbed":"market.btcusdt.mbp.400","ts":1798221439665}';

const ACK_SUB_UNKNOWN =
    '{"status":"error","ts":1798221439665,"id":"sub2","err-code":"bad-request","err-msg":"invalid symbol nopeusdt"}';

const PING = '{"ping":1798221428850}';

const SNAPSHOT_BTC =
    '{"id":"snap1","status":"ok","ts":1798221439664,"rep":"market.btcusdt.mbp.400","data":{"seqNum":196916121135,"bids":[[49312.23,0.041843],[49311.59,0.036268]],"asks":[[49405.42,0.046611]]}}';

const DELTA_BTC =
    '{"ch":"market.btcusdt.mbp.400","ts":1798221427820,"tick":{"seqNum":196916117703,"prevSeqNum":196916117675,"bids":[[49307.36,0.100237],[49290.06,0.0]],"asks":[[49371.47,0.052988]]}}';

const delta = (
    prevSeqNum: number,
    seqNum: number,
    bids: Array<[number, number]> = [],
    asks: Array<[number, number]> = [],
): HtxDelta => ({ prevSeqNum, seqNum, bids, asks });

const snapshot = (
    seqNum: number,
    bids: Array<[number, number]> = [],
    asks: Array<[number, number]> = [],
): HtxSnapshot => ({ seqNum, bids, asks });

describe("htx", () => {
    test("symbols map to the USDT MBP 400 topic", () => {
        expect(topicForSymbol("btc")).toBe("market.btcusdt.mbp.400");
        expect(topicForSymbol("RATS")).toBe("market.ratsusdt.mbp.400");
        expect(topicForSymbol(" btc ")).toBe("market.btcusdt.mbp.400");
    });

    test("request frames round-trip", () => {
        expect(subscribeFrame("market.btcusdt.mbp.400", "1")).toEqual({
            sub: "market.btcusdt.mbp.400",
            id: "1",
        });
        expect(unsubscribeFrame("market.btcusdt.mbp.400", "2")).toEqual({
            unsub: "market.btcusdt.mbp.400",
            id: "2",
        });
        expect(snapshotRequestFrame("market.btcusdt.mbp.400", "3")).toEqual({
            req: "market.btcusdt.mbp.400",
            id: "3",
        });
        expect(pongFrame(123)).toEqual({ pong: 123 });
    });

    test("gzip and plain frames decode to text", () => {
        expect(decodeFrame(gzipSync(Buffer.from(PING)))).toBe(PING);
        expect(decodeFrame(Buffer.from(PING))).toBe(PING);
    });

    test("rate limit errors are told apart from invalid symbols", () => {
        expect(
            isHtxRateLimitError(
                "bad-request",
                "429 too many request topic is market.btcusdt.mbp.400",
            ),
        ).toBe(true);
        expect(
            isHtxRateLimitError(
                "rate-too-many-requests",
                "exceeded rate limit",
            ),
        ).toBe(true);
        expect(isHtxRateLimitError("4000", "too.many.request")).toBe(true);
        expect(
            isHtxRateLimitError("bad-request", "invalid symbol nopeusdt"),
        ).toBe(false);
    });

    test("acks, errors, pings and pushes parse", () => {
        expect(parseFrame(ACK_SUB_BTC)).toEqual({
            type: "ack",
            id: "sub1",
            action: "sub",
            topic: "market.btcusdt.mbp.400",
        });
        expect(parseFrame(ACK_SUB_UNKNOWN)).toEqual({
            type: "error",
            id: "sub2",
            code: "bad-request",
            message: "invalid symbol nopeusdt",
        });
        expect(parseFrame(PING)).toEqual({ type: "ping", ts: 1798221428850 });
        expect(parseFrame(SNAPSHOT_BTC)).toEqual({
            type: "ack",
            id: "snap1",
            action: "req",
            topic: "market.btcusdt.mbp.400",
            snapshot: {
                seqNum: 196916121135,
                bids: [
                    [49312.23, 0.041843],
                    [49311.59, 0.036268],
                ],
                asks: [[49405.42, 0.046611]],
            },
        });
        expect(parseFrame(DELTA_BTC)).toEqual({
            type: "delta",
            topic: "market.btcusdt.mbp.400",
            delta: {
                seqNum: 196916117703,
                prevSeqNum: 196916117675,
                bids: [
                    [49307.36, 0.100237],
                    [49290.06, 0],
                ],
                asks: [[49371.47, 0.052988]],
            },
        });
        expect(parseFrame("not json")).toBeUndefined();
        expect(parseFrame("null")).toBeUndefined();
        expect(parseFrame('{"unknown":true}')).toEqual({ type: "other" });
    });

    test("buffered deltas apply after a matching snapshot", () => {
        const topic = topicForSymbol("btc");
        const feed = new HtxFeed();

        expect(feed.subscribe(topic, 1)).toBe(true);
        expect(feed.subscribe(topic, 1)).toBe(false);

        expect(feed.handleDelta(topic, delta(10, 11, [[100, 1]]))).toEqual({
            type: "buffered",
        });
        expect(feed.handleDelta(topic, delta(11, 12, [], [[101, 2]]))).toEqual({
            type: "buffered",
        });

        expect(
            feed.handleSnapshot(topic, snapshot(10, [[99, 1]], [[102, 1]])),
        ).toEqual({ type: "applied", cmcId: 1 });
        expect(feed.isSynced(topic)).toBe(true);
        expect(feed.top(topic, 50)).toEqual({
            bids: [
                [100, 1],
                [99, 1],
            ],
            asks: [
                [101, 2],
                [102, 1],
            ],
        });
    });

    test("live deltas update the anchored book; duplicates are ignored", () => {
        const topic = topicForSymbol("btc");
        const feed = new HtxFeed();

        feed.subscribe(topic, 1);
        feed.handleSnapshot(topic, snapshot(10, [[100, 1]], [[101, 1]]));

        expect(
            feed.handleDelta(topic, delta(10, 11, [[100, 0]], [[102, 2]])),
        ).toEqual({ type: "applied", cmcId: 1 });
        expect(feed.handleDelta(topic, delta(10, 11))).toEqual({
            type: "ignored",
        });
        expect(feed.top(topic, 50)).toEqual({
            bids: [],
            asks: [
                [101, 1],
                [102, 2],
            ],
        });
    });

    test("a sequence gap drops the book until a new snapshot anchors", () => {
        const topic = topicForSymbol("btc");
        const feed = new HtxFeed();

        feed.subscribe(topic, 1);
        feed.handleSnapshot(topic, snapshot(10, [[100, 1]], [[101, 1]]));

        expect(feed.handleDelta(topic, delta(12, 13, [[95, 1]]))).toEqual({
            type: "resync",
            cmcId: 1,
            reason: "sequence gap prev=12 last=10",
        });
        expect(feed.isSynced(topic)).toBe(false);
        expect(feed.top(topic, 50)).toBeUndefined();

        // The gap frame stays buffered as the anchor for the next snapshot.
        expect(
            feed.handleSnapshot(topic, snapshot(12, [[100, 1]], [[101, 1]])),
        ).toEqual({ type: "applied", cmcId: 1 });
        expect(feed.top(topic, 50)).toEqual({
            bids: [
                [100, 1],
                [95, 1],
            ],
            asks: [[101, 1]],
        });
    });

    test("a snapshot older than buffered deltas is rejected", () => {
        const topic = topicForSymbol("btc");
        const feed = new HtxFeed();

        feed.subscribe(topic, 1);
        feed.handleDelta(topic, delta(9, 10, [[100, 1]]));

        expect(
            feed.handleSnapshot(topic, snapshot(8, [[90, 1]], [[110, 1]])),
        ).toEqual({
            type: "resync",
            cmcId: 1,
            reason: "snapshot seq=8 is older than buffered deltas",
        });
        expect(feed.isSynced(topic)).toBe(false);
    });

    test("a snapshot ahead of buffered deltas replaces the book", () => {
        const topic = topicForSymbol("btc");
        const feed = new HtxFeed();

        feed.subscribe(topic, 1);
        feed.handleDelta(topic, delta(5, 6, [[100, 1]]));

        expect(
            feed.handleSnapshot(topic, snapshot(10, [[99, 2]], [[101, 2]])),
        ).toEqual({ type: "applied", cmcId: 1 });
        expect(feed.top(topic, 50)).toEqual({
            bids: [[99, 2]],
            asks: [[101, 2]],
        });

        // Older buffered deltas were discarded; the chain continues at 10.
        expect(feed.handleDelta(topic, delta(10, 11, [[98, 1]]))).toEqual({
            type: "applied",
            cmcId: 1,
        });
        expect(feed.top(topic, 50)?.bids).toEqual([
            [99, 2],
            [98, 1],
        ]);
    });

    test("a broken chain inside buffered deltas keeps the remainder", () => {
        const topic = topicForSymbol("btc");
        const feed = new HtxFeed();

        feed.subscribe(topic, 1);
        feed.handleDelta(topic, delta(1, 2, [[100, 1]]));
        feed.handleDelta(topic, delta(4, 5, [[95, 1]]));

        expect(
            feed.handleSnapshot(topic, snapshot(1, [[101, 1]], [[102, 1]])),
        ).toEqual({
            type: "resync",
            cmcId: 1,
            reason: "buffered delta chain broke",
        });
        expect(feed.top(topic, 50)).toBeUndefined();

        expect(
            feed.handleSnapshot(topic, snapshot(4, [[101, 1]], [[102, 1]])),
        ).toEqual({ type: "applied", cmcId: 1 });
        expect(feed.top(topic, 50)).toEqual({
            bids: [
                [101, 1],
                [95, 1],
            ],
            asks: [[102, 1]],
        });
    });

    test("disconnect clears books but keeps topics; unsubscribe forgets it", () => {
        const topic = topicForSymbol("btc");
        const feed = new HtxFeed();

        feed.subscribe(topic, 7);
        feed.handleSnapshot(topic, snapshot(10, [[100, 1]], [[101, 1]]));
        feed.clearBooks();

        expect(feed.listTopics()).toEqual([topic]);
        expect(feed.cmcId(topic)).toBe(7);
        expect(feed.isSynced(topic)).toBe(false);
        expect(feed.top(topic, 50)).toBeUndefined();

        expect(feed.unsubscribe(topic)).toBe(true);
        expect(feed.has(topic)).toBe(false);
    });
});
