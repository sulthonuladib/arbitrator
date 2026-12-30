import { describe, expect, test } from "bun:test";

import { Value } from "typebox/value";

import {
    type DepthDiff,
    diffStream,
    isStreamTicker,
    parseDepthSnapshot,
    parseFrame,
    parseStreamData,
    PUBLISH_LEVELS,
    TokocryptoDepthBodySchema,
    TokocryptoStreamEventSchema,
    snapshotBook,
    snapshotStream,
    streamTicker,
    toLevel,
    TokocryptoBook,
} from "./tokocrypto";

// Live captures (2025-12-10). Levels trimmed to a few per side; the ids are
// the real ones from the captured frames.
const SNAPSHOT_FRAME =
    '{"stream":"btcidr@depth20","data":{"lastUpdateId":310155863,"bids":[["889231629.00","0.01344000"],["889216874.00","0.00020000"],["889209184.00","0.01234000"]],"asks":[["891921592.00","0.05172000"],["891921593.00","0.00621000"],["891921595.00","0.00621000"]]}}';

const DIFF_FRAME =
    '{"stream":"veloidr@depth","data":{"e":"depthUpdate","E":1796891210190,"T":1796891210180,"s":"VELOIDR","U":3439865329,"u":3439865338,"pu":3439865318,"b":[["34.0000","10281.0000"],["33.0000","716357.0000"],["32.0000","0.0000"]],"a":[["35.0000","88.0000"],["36.0000","876.0000"]]}}';

const ACK_FRAME = '{"result":null,"id":1}';

// Live capture of GET /open/v1/market/depth?symbol=VELO_IDR&limit=5.
const DEPTH_RESPONSE = {
    code: 0,
    msg: "Success",
    data: {
        lastUpdateId: 3439865318,
        E: 1796891204533,
        T: 1796891204514,
        symbol: "VELOIDR",
        bids: [
            ["34.0000", "10281.0000"],
            ["33.0000", "716357.0000"],
            ["32.0000", "406368.0000"],
            ["31.0000", "421395.0000"],
            ["30.0000", "390114.0000"],
        ],
        asks: [
            ["35.0000", "88.0000"],
            ["36.0000", "876.0000"],
            ["37.0000", "906.0000"],
            ["38.0000", "841.0000"],
            ["39.0000", "79423.0000"],
        ],
    },
    timestamp: 1796891208419,
};

const diffFor = (
    previous: number,
    final: number,
    bids: Array<[number, number]> = [],
    asks: Array<[number, number]> = [],
): DepthDiff => ({
    first: previous + 1,
    final,
    previous,
    bids,
    asks,
});

describe("tokocrypto", () => {
    test("stream names: partial depth on the legacy host, diff on the new one", () => {
        expect(snapshotStream("BTC")).toBe("btcidr@depth20");
        expect(snapshotStream("BTC_IDR")).toBe("btcidr@depth20");
        expect(diffStream("VELO")).toBe("veloidr@depth");
        expect(diffStream("velo_idr")).toBe("veloidr@depth");
        expect(diffStream("1000SATS")).toBe("1000satsidr@depth");
    });

    test("streamTicker recovers the base ticker", () => {
        expect(streamTicker("btcidr@depth20")).toBe("BTC");
        expect(streamTicker("veloidr@depth")).toBe("VELO");
        expect(streamTicker("jellyjellyidr@depth")).toBe("JELLYJELLY");
        expect(streamTicker("uidr@depth20")).toBe("U");
    });

    test("only alphanumeric tickers are subscribed", () => {
        expect(isStreamTicker("BTC")).toBe(true);
        expect(isStreamTicker("1000SATS")).toBe(true);
        expect(isStreamTicker("BTC_IDR")).toBe(true);
        // A malformed stream closes the whole socket with 1008.
        expect(isStreamTicker("USDT-USD")).toBe(false);
        expect(isStreamTicker("A.B")).toBe(false);
        expect(isStreamTicker("")).toBe(false);
        expect(isStreamTicker("IDR")).toBe(false);
    });

    test("partial depth snapshot becomes [price, idr_notional]", () => {
        const frame = parseFrame(SNAPSHOT_FRAME);
        expect(frame?.type).toBe("snapshot");

        if (frame?.type !== "snapshot") return;

        expect(frame.stream).toBe("btcidr@depth20");
        expect(frame.lastUpdateId).toBe(310155863);
        expect(frame.book.asks).toHaveLength(3);
        expect(frame.book.bids).toHaveLength(3);
        // Best ask 891921592 IDR x 0.05172 BTC, best bid 889231629 x 0.01344.
        expect(frame.book.asks[0]).toEqual([891921592, 891921592 * 0.05172]);
        expect(frame.book.bids[0]).toEqual([889231629, 889231629 * 0.01344]);
        expect(frame.book.asks[1]![0]).toBeGreaterThan(frame.book.asks[0]![0]);
        expect(frame.book.bids[1]![0]).toBeLessThan(frame.book.bids[0]![0]);
    });

    test("diff frames keep the pu chain and raw sizes", () => {
        const frame = parseFrame(DIFF_FRAME);
        expect(frame?.type).toBe("diff");

        if (frame?.type !== "diff") return;

        expect(frame.stream).toBe("veloidr@depth");
        expect(frame.diff).toEqual({
            first: 3439865329,
            final: 3439865338,
            previous: 3439865318,
            bids: [
                [34, 10281],
                [33, 716357],
                // Size 0 removes the level.
                [32, 0],
            ],
            asks: [
                [35, 88],
                [36, 876],
            ],
        });
    });

    test("SDK-delivered stream data parses like the envelope", () => {
        // The binance SDK emits `data` with the stream name beside it.
        const envelope = JSON.parse(DIFF_FRAME);
        const event = Value.Parse(TokocryptoStreamEventSchema, envelope.data);

        expect(parseFrame(DIFF_FRAME)).toEqual(
            parseStreamData(envelope.stream, event),
        );
        // Control responses are the SDK's concern, not a book.
        expect(parseFrame(ACK_FRAME)).toBeUndefined();
    });

    test("an SDK-stamped snapshot (`e: depth20`) stays a snapshot", () => {
        // Live capture of what the binance SDK emits for the legacy host.
        const event = {
            lastUpdateId: 311311515,
            e: "depth20",
            bids: [["885008102.00", "0.01312000"]],
            asks: [["886000000.00", "0.02000000"]],
            wsMarket: "spot",
            streamName: "btcidr@depth20",
            wsKey: "main",
            isWSAPIResponse: false,
        };

        expect(Value.Check(TokocryptoStreamEventSchema, event)).toBe(true);

        const frame = parseStreamData(
            "btcidr@depth20",
            Value.Parse(TokocryptoStreamEventSchema, event),
        );

        expect(frame.type).toBe("snapshot");
    });

    test("unusable frames are ignored", () => {
        expect(parseFrame("not json")).toBeUndefined();
        expect(parseFrame("[]")).toBeUndefined();
        expect(parseFrame("{}")).toBeUndefined();
        // A book frame without a stream name cannot be attributed.
        expect(
            parseFrame('{"data":{"lastUpdateId":1,"bids":[],"asks":[]}}'),
        ).toBeUndefined();
        expect(
            parseFrame('{"stream":"btcidr@depth20","data":{"bids":[]}}'),
        ).toBeUndefined();
        // A diff without its sequence fields is not usable.
        expect(
            parseFrame(
                '{"stream":"veloidr@depth","data":{"e":"depthUpdate","u":2,"pu":1}}',
            ),
        ).toBeUndefined();
    });

    test("malformed levels are dropped, not fatal", () => {
        const frame = parseFrame(
            '{"stream":"btcidr@depth20","data":{"lastUpdateId":2,"bids":[["1.5","2"],["x","1"]],"asks":[]}}',
        );

        expect(frame?.type).toBe("snapshot");

        if (frame?.type !== "snapshot") return;
        expect(frame.book.bids).toEqual([[1.5, 3]]);
        expect(frame.book.asks).toEqual([]);
        expect(toLevel(["x", "1"])).toBeUndefined();
    });

    test("rest depth snapshot is parsed, a non-zero code is not", () => {
        const snapshot = parseDepthSnapshot(DEPTH_RESPONSE);
        expect(snapshot?.lastUpdateId).toBe(3439865318);
        expect(snapshot?.bids[0]).toEqual(["34.0000", "10281.0000"]);
        // Live answer to `limit=2`: `{ code: 1106, msg: "Incorrect Page number" }`.
        expect(parseDepthSnapshot({ code: 1106 })).toBeUndefined();
        expect(
            Value.Check(TokocryptoDepthBodySchema, {
                code: 1106,
                msg: "Incorrect Page number",
            }),
        ).toBe(true);
        expect(parseDepthSnapshot({ code: 0 })).toBeUndefined();
    });

    test("a REST depth snapshot becomes a publishable book", () => {
        const snapshot = parseDepthSnapshot(DEPTH_RESPONSE);

        if (!snapshot) throw new Error("live depth capture must parse");
        const book = snapshotBook(snapshot);

        expect(book.bids[0]).toEqual([34, 34 * 10281]);
        expect(book.asks[0]).toEqual([35, 35 * 88]);
        expect(book.bids.map(([price]) => price)).toEqual([34, 33, 32, 31, 30]);
        expect(book.asks.map(([price]) => price)).toEqual([35, 36, 37, 38, 39]);
    });

    test("book seeds from REST and chains diffs by pu", () => {
        const snapshot = parseDepthSnapshot(DEPTH_RESPONSE);

        if (!snapshot) throw new Error("live depth capture must parse");
        const book = new TokocryptoBook();
        book.seed(snapshot);
        expect(book.seeded).toBe(true);
        expect(book.lastUpdateId).toBe(3439865318);

        expect(
            book.apply(diffFor(3439865338, 3439865340, [[34, 0]], [[35, 50]])),
        ).toBe("gap");
        expect(book.lastUpdateId).toBe(3439865318);

        expect(
            book.apply(diffFor(3439865318, 3439865338, [[34, 0]], [[35, 50]])),
        ).toBe("applied");
        expect(book.lastUpdateId).toBe(3439865338);
        const levels = book.levels();
        // 34 was removed, so 33 is the best bid; 35 was replaced.
        expect(levels.bids[0]![0]).toBe(33);
        expect(levels.asks[0]).toEqual([35, 35 * 50]);

        // A frame that predates the last applied one is stale, not a gap.
        expect(book.apply(diffFor(3439865310, 3439865320))).toBe("stale");
        expect(book.lastUpdateId).toBe(3439865338);
    });

    test("a frame that straddles the snapshot point is applied", () => {
        const book = new TokocryptoBook();
        book.seed({
            lastUpdateId: 100,
            bids: [["10", "1"]],
            asks: [["11", "1"]],
        });
        // `pu` 95 < snapshot 100 <= `u` 105: the buffered frame overlaps the
        // snapshot instead of chaining off it.
        expect(book.apply(diffFor(95, 105, [[10, 2]], []))).toBe("applied");
        expect(book.lastUpdateId).toBe(105);
        expect(book.levels().bids[0]).toEqual([10, 20]);

        // A frame that starts after the snapshot point is a real gap.
        expect(book.apply(diffFor(110, 120))).toBe("gap");
    });

    test("unseeded book never applies and never publishes", () => {
        const book = new TokocryptoBook();
        expect(book.apply(diffFor(1, 2))).toBe("gap");
        expect(book.isEmpty).toBe(true);
        expect(book.levels()).toEqual({ asks: [], bids: [] });
    });

    test("book trims to its depth so stale levels cannot resurface", () => {
        const book = new TokocryptoBook(2);
        book.seed({
            lastUpdateId: 10,
            bids: [
                ["10", "1"],
                ["9", "1"],
                ["8", "1"],
            ],
            asks: [
                ["11", "1"],
                ["12", "1"],
                ["13", "1"],
            ],
        });
        const levels = book.levels();
        expect(levels.bids.map(([price]) => price)).toEqual([10, 9]);
        expect(levels.asks.map(([price]) => price)).toEqual([11, 12]);
    });

    test("taking the best levels uncovers the next known ones", () => {
        const book = new TokocryptoBook();

        // 100 asks from 101 up; the exchange never repeats unchanged levels.
        book.seed({
            lastUpdateId: 10,
            bids: [["99", "1"]],
            asks: Array.from({ length: 100 }, (_, index) => [
                String(101 + index),
                "1",
            ]),
        });
        expect(book.levels().asks).toHaveLength(PUBLISH_LEVELS);

        const taken = Array.from(
            { length: 30 },
            (_, index): [number, number] => [101 + index, 0],
        );

        expect(book.apply(diffFor(10, 11, [], taken))).toBe("applied");

        // Without a gap: 131, 132, 133, ...
        expect(book.levels().asks.map(([price]) => price)).toEqual(
            Array.from({ length: PUBLISH_LEVELS }, (_, index) => 131 + index),
        );
    });
});
