import { describe, expect, test } from "bun:test";

import {
    DEPTH_LEVELS,
    isLbankAck,
    isLbankDepthPush,
    LbankAckCode,
    MAX_PAIRS_PER_FRAME,
    chunkPairs,
    pairForSymbol,
    parseFrame,
    pingFrame,
    pongFrame,
    subscribeFrame,
    unsubscribeFrame,
} from "./lbank";

/**
 * Live captures from wss://openapi.lbank.com/wss/openapi/public (2026-12-10):
 * a 50-level depth push for BTC_USDT, the three acks of one 3-pair subscribe
 * frame (two accepted, one 40002), an unsubscribe ack, a server ping and the
 * pong the client sent back.
 */
const PUSH_BTC_USDT = `{"ts":1796891256729,"tps":{"ch":"spot","t":"depth","p":{"l":50,"pairs":["BTC_USDT"]}},"data":{"s":"BTC_USDT","l":50,"b":[["48263.4","1.93198"],["48262.99","0.00017"],["48262.6","0.00032"],["48262.59","0.24331"],["48262.58","0.79773"],["48262.3","0.0006"],["48262.12","0.00014"],["48261.89","0.00015"],["48261.61","0.0003"],["48261.33","0.00052"],["48260.69","0.01567"],["48260.68","0.00015"],["48260.58","0.00062"],["48260.4","0.00044"],["48260.36","0.00059"],["48260.11","0.00016"],["48259.39","0.00051"],["48259.24","0.00015"],["48259.18","0.00879"],["48259.12","0.00018"],["48259.04","0.00362"],["48258.98","0.00016"],["48258.89","0.00017"],["48258.74","0.07321"],["48258.72","0.00474"],["48258.67","0.00989"],["48258.61","0.00031"],["48258.56","0.00419"],["48258.42","0.00059"],["48257.78","0.00491"],["48257.69","0.00021"],["48257.45","0.00051"],["48257.28","0.00019"],["48256.89","0.00016"],["48256.7","1.32824"],["48256.69","1.52286"],["48256.67","0.00014"],["48256.49","0.00017"],["48256.48","0.00058"],["48256.28","0.85237"],["48256.27","0.72518"],["48256.19","0.68688"],["48255.93","0.64549"],["48255.63","0.00804"],["48255.61","0.00031"],["48255.51","0.00058"],["48254.91","0.00027"],["48254.79","0.00015"],["48254.56","0.00277"],["48254.54","0.0006"]],"a":[["48263.41","0.41883"],["48263.66","0.00016"],["48263.71","0.00031"],["48264.05","0.00015"],["48265.54","0.00028"],["48265.55","0.04883"],["48267.09","0.00018"],["48267.81","0.00031"],["48267.82","0.03315"],["48267.83","0.11367"],["48267.84","0.03399"],["48267.87","0.00033"],["48267.88","0.05674"],["48268.19","0.00026"],["48268.28","0.15031"],["48269.73","0.00179"],["48269.74","0.8189"],["48269.75","1.28114"],["48269.87","0.00551"],["48270.32","0.00057"],["48271.03","0.0006"],["48271.52","0.00031"],["48271.62","0.0088"],["48271.71","0.00016"],["48271.84","0.00068"],["48271.9","0.00026"],["48271.93","0.00064"],["48272","0.00056"],["48272.14","0.63675"],["48272.37","0.00024"],["48272.59","1.85896"],["48272.68","0.00016"],["48272.75","0.00015"],["48272.97","0.00052"],["48273.07","0.01008"],["48273.14","0.00053"],["48273.49","0.01328"],["48273.5","0.27801"],["48273.74","0.00015"],["48274.93","0.00816"],["48275.23","0.00276"],["48275.29","0.00015"],["48275.3","0.00056"],["48275.4","0.00617"],["48275.99","0.06879"],["48276.69","0.00016"],["48276.9","0.00017"],["48277.03","0.3694"],["48277.06","0.29898"],["48277.26","0.00021"]],"t":1796891256729,"q":8887329130}}`;

const ACK_SUB_BTC = `{"data":{"op":"sub","code":200,"message":"success"},"sessionId":"/172.30.15.239:582007902b1dd-7ab4-4e8f-9fda-6e2f04721cef","tid":"cap-sub","tps":{"ch":"spot","p":{"l":50,"pairs":["BTC_USDT"]},"t":"depth"},"ts":1796891892887}`;

const ACK_SUB_UNKNOWN = `{"data":{"op":"sub","code":40002,"message":"symbol not found: NOPE_USDT"},"sessionId":"/172.30.15.239:582007902b1dd-7ab4-4e8f-9fda-6e2f04721cef","tid":"cap-sub","tps":{"ch":"spot","p":{"pairs":["NOPE_USDT"]},"t":"depth"},"ts":1796891892888}`;

const ACK_UNSUB_ETH = `{"data":{"op":"unsub","code":200,"message":"success"},"sessionId":"/172.30.15.239:582007902b1dd-7ab4-4e8f-9fda-6e2f04721cef","tps":{"ch":"spot","p":{"l":50,"pairs":["ETH_USDT"]},"t":"depth"},"ts":1796891903881}`;

const SERVER_PING = `{"op":"ping","ts":1796891902274}`;

const PONG_REPLY = `{"op":"pong","sts":1796891934476,"ts":1796891799000}`;

describe("lbank", () => {
    test("symbols map to LBank's upper-case underscore pair", () => {
        expect(pairForSymbol("BTC")).toBe("BTC_USDT");
        // CMC's baseSymbol is not always upper case.
        expect(pairForSymbol("rats")).toBe("RATS_USDT");
        expect(pairForSymbol(" btc_usdt ")).toBe("BTC_USDT");
    });

    test("pairs are batched 10 per frame", () => {
        const pairs = Array.from({ length: 25 }, (_, i) => `C${i}_USDT`);
        const chunks = chunkPairs(pairs);
        expect(chunks.map((chunk) => chunk.length)).toEqual([10, 10, 5]);
        expect(MAX_PAIRS_PER_FRAME).toBe(10);
        expect(chunks.flat()).toEqual(pairs);
    });

    test("depth push is a full snapshot of [price, base_volume]", () => {
        const frame = parseFrame(PUSH_BTC_USDT);
        expect(frame?.type).toBe("depth");

        if (frame?.type !== "depth") return;

        expect(frame.pair).toBe("BTC_USDT");
        expect(frame.asks).toHaveLength(50);
        expect(frame.bids).toHaveLength(50);
        expect(frame.bids[0]).toEqual([48263.4, 1.93198]);
        expect(frame.asks[0]).toEqual([48263.41, 0.41883]);
        // Bids descend from the best bid, asks ascend from the best ask.
        expect(frame.bids[1]![0]).toBeLessThan(frame.bids[0]![0]);
        expect(frame.asks[1]![0]).toBeGreaterThan(frame.asks[0]![0]);
        expect(frame.bids[0]![0]).toBeLessThan(frame.asks[0]![0]);
    });

    test("sub ack names the one pair it covers", () => {
        expect(parseFrame(ACK_SUB_BTC)).toEqual({
            type: "ack",
            action: "sub",
            pair: "BTC_USDT",
            code: 200,
            message: "success",
        });
    });

    test("an unknown pair is rejected per ack", () => {
        expect(parseFrame(ACK_SUB_UNKNOWN)).toEqual({
            type: "ack",
            action: "sub",
            pair: "NOPE_USDT",
            code: 40002,
            message: "symbol not found: NOPE_USDT",
        });
    });

    test("unsub ack is recognised", () => {
        expect(parseFrame(ACK_UNSUB_ETH)).toMatchObject({
            type: "ack",
            action: "unsub",
            pair: "ETH_USDT",
            code: 200,
        });
    });

    test("heartbeat is JSON in both directions", () => {
        expect(parseFrame(SERVER_PING)).toEqual({
            type: "ping",
            ts: 1796891902274,
        });
        // The pong to our own ping carries ts (echoed) and sts (server time).
        expect(parseFrame(PONG_REPLY)).toEqual({
            type: "pong",
            ts: 1796891799000,
        });
        expect(pongFrame(1796891902274)).toEqual({
            op: "pong",
            ts: 1796891902274,
        });
        expect(pingFrame(1)).toEqual({ op: "ping", ts: 1 });
    });

    test("a dropped frame comes back as a bare {}", () => {
        expect(parseFrame("{}")).toEqual({ type: "invalid" });
        expect(parseFrame("not json")).toBeUndefined();
        expect(parseFrame("null")).toBeUndefined();
        expect(parseFrame('{"op":"something-else"}')).toEqual({
            type: "other",
        });
    });

    test("a non-JSON frame is answered in plain text", () => {
        // Live capture: the reply to sending `not json`.
        expect(parseFrame("Unsupported message: not json")).toEqual({
            type: "unsupported",
            message: "not json",
        });
    });

    test("the connector's pre-parsed objects parse like text", () => {
        // The connector hands `{...}` frames over already parsed.
        for (const raw of [PUSH_BTC_USDT, ACK_SUB_UNKNOWN, SERVER_PING]) {
            expect(parseFrame(JSON.parse(raw))).toEqual(parseFrame(raw));
        }
    });

    test("guards narrow the live captures to their wire types", () => {
        const push: unknown = JSON.parse(PUSH_BTC_USDT);
        expect(isLbankDepthPush(push)).toBe(true);

        if (isLbankDepthPush(push)) {
            expect(push.data.q).toBe(8887329130);
            expect(push.tps?.p.pairs).toEqual(["BTC_USDT"]);
        }

        const rejected: unknown = JSON.parse(ACK_SUB_UNKNOWN);
        expect(isLbankAck(rejected)).toBe(true);

        if (isLbankAck(rejected)) {
            expect(rejected.data.code).toBe(LbankAckCode.UnknownSymbol);
            // A rejected ack drops the depth level.
            expect(rejected.tps.p.l).toBeUndefined();
        }

        // The unsub ack carries no tid.
        const unsub: unknown = JSON.parse(ACK_UNSUB_ETH);
        expect(isLbankAck(unsub) && unsub.tid).toBeUndefined();
        expect(isLbankAck(JSON.parse(SERVER_PING))).toBe(false);
        expect(isLbankDepthPush(JSON.parse(ACK_SUB_BTC))).toBe(false);
    });

    test("subscribe frame round-trips", () => {
        const pairs = ["BTC_USDT", "ETH_USDT"];
        const frame = subscribeFrame(pairs, "tid-1");
        expect(frame.op).toBe("sub");
        expect(frame.tid).toBe("tid-1");
        expect(frame.tps).toEqual([
            { t: "depth", ch: "spot", p: { pairs, l: DEPTH_LEVELS } },
        ]);

        // Unsubscribing depth must repeat the level.
        const unsub = unsubscribeFrame(["ETH_USDT"], "tid-2");
        expect(unsub.op).toBe("unsub");
        expect(unsub.tps).toEqual([
            {
                t: "depth",
                ch: "spot",
                p: { pairs: ["ETH_USDT"], l: DEPTH_LEVELS },
            },
        ]);
    });
});
