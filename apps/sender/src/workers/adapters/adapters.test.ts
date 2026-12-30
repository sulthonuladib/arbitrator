import { describe, expect, test } from "bun:test";

import { Type } from "typebox";
import { Value } from "typebox/value";

import { workerAdapters } from "../../orchestrator/registry";
import {
    type BookState,
    type BookStreamContext,
    isRawFrame,
    type OutboundFrame,
} from "../book-stream";
import { LocalOrderbook } from "../local-orderbook";
import { bitgetAdapter } from "./bitget";
import { bybitAdapter } from "./bybit";
import { okxAdapter } from "./okx";

type Call = [string, ...unknown[]];

/** A fake runtime that records what the adapter asks for. */
function harness(keys: string[]) {
    const calls: Call[] = [];

    const states = new Map<string, BookState>(
        keys.map((key) => [
            key,
            {
                key,
                cmcId: 1,
                book: new LocalOrderbook(),
                synced: false,
                attempts: 1,
                rejected: false,
                announced: false,
                snapshotCrossed: false,
            },
        ]),
    );

    const ctx: BookStreamContext = {
        get: (key) => states.get(key),
        snapshot(state, _bids, _asks, meta) {
            calls.push(["snapshot", state.key, meta?.sequence]);
            state.synced = true;
            state.sequence = meta?.sequence;
        },
        delta(state, _bids, _asks, meta) {
            calls.push(["delta", state.key, meta?.sequence]);

            if (meta?.sequence !== undefined) state.sequence = meta.sequence;
        },
        resync(state, reason) {
            calls.push(["resync", state.key, reason]);
            state.synced = false;
        },
        reject: (key, message) => calls.push(["reject", key, message]),
        retry: (key) => calls.push(["retry", key]),
        error: (message) => calls.push(["error", message]),
    };

    return { calls, ctx };
}

type Adapter = { handleFrame(text: string, ctx: BookStreamContext): void };

const send = (adapter: Adapter, ctx: BookStreamContext, frame: OutboundFrame) =>
    adapter.handleFrame(isRawFrame(frame) ? frame : JSON.stringify(frame), ctx);

/** Bybit tags each subscribe frame with a `req_id`. */
const ReqIdSchema = Type.Object({ req_id: Type.String() });

const kinds = (calls: Call[]) => calls.map((call) => call.slice(0, 3));

describe("okx", () => {
    const arg = { channel: "books", instId: "BTC-USDT" };

    const book = (action: string, prevSeqId: number, seqId: number) => ({
        arg,
        action,
        data: [
            {
                asks: [["60571.4", "0.09909247", "0", "5"]],
                bids: [["60571.3", "0.33910982", "0", "4"]],
                ts: "1796136104408",
                checksum: 0,
                seqId,
                prevSeqId,
            },
        ],
    });

    test("keys and frames", () => {
        expect(okxAdapter.url).toBe("wss://ws.okx.com/ws/v5/public");
        expect(okxAdapter.keyForSymbol("btc")).toBe("BTC-USDT");
        expect(okxAdapter.subscribeFrame(["BTC-USDT"])).toEqual({
            op: "subscribe",
            args: [arg],
        });
    });

    test("the documented sequence cases", () => {
        const { calls, ctx } = harness(["BTC-USDT"]);
        send(okxAdapter, ctx, book("update", 8, 9)); // before snapshot
        send(okxAdapter, ctx, book("snapshot", -1, 10));
        send(okxAdapter, ctx, book("update", 10, 15)); // normal
        send(okxAdapter, ctx, book("update", 15, 15)); // no-change heartbeat
        send(okxAdapter, ctx, book("update", 15, 3)); // maintenance reset
        send(okxAdapter, ctx, book("update", 3, 5)); // after reset
        send(okxAdapter, ctx, book("update", 7, 9)); // gap
        expect(kinds(calls)).toEqual([
            ["snapshot", "BTC-USDT", 10],
            ["delta", "BTC-USDT", 15],
            ["delta", "BTC-USDT", 15],
            ["delta", "BTC-USDT", 3],
            ["delta", "BTC-USDT", 5],
            ["resync", "BTC-USDT", "sequence gap prevSeqId=7 last=5"],
        ]);
    });

    test("errors map to the pair named in the message; notices are reported", () => {
        const { calls, ctx } = harness(["NOPE-USDT"]);
        send(okxAdapter, ctx, {
            event: "error",
            msg: "Subscribe failed, wrong URL or channel:books,instId:NOPE-USDT doesn't exist. Please use the correct URL, channel and parameters referring to API document.",
            code: "60018",
            connId: "619038a5",
        });
        send(okxAdapter, ctx, {
            event: "subscribe",
            arg: { channel: "books", instId: "NOPE-USDT" },
            connId: "619038a5",
        });
        send(okxAdapter, ctx, {
            event: "notice",
            msg: "WebSocket port 8443 will be retired soon. Please migrate to port 443.",
            code: "64010",
            connId: "619038a5",
        });
        send(okxAdapter, ctx, "pong");
        expect(calls.map((call) => call.slice(0, 2))).toEqual([
            ["reject", "NOPE-USDT"],
            [
                "error",
                "notice 64010 WebSocket port 8443 will be retired soon. Please migrate to port 443.",
            ],
        ]);
    });
});

describe("bitget", () => {
    test("one request holds a whole connection within 4096 bytes", () => {
        const coins = workerAdapters.bitget.maxSubscriptionsPerConnection;

        const keys = Array.from({ length: coins }, (_, index) =>
            bitgetAdapter.keyForSymbol(`LONGSYMBOL${index}`),
        );

        expect(bitgetAdapter.batchSize).toBeGreaterThanOrEqual(coins);
        expect(
            JSON.stringify(bitgetAdapter.subscribeFrame(keys)).length,
        ).toBeLessThan(4096);
        expect(
            JSON.stringify(bitgetAdapter.unsubscribeFrame(keys)).length,
        ).toBeLessThan(4096);
    });

    const arg = { instType: "SPOT", channel: "books", instId: "BTCUSDT" };

    const book = (action: string, pseq: number, seq: number) => ({
        action,
        arg,
        data: [
            {
                asks: [["60573.33", "0.000012"]],
                bids: [["60573.32", "2.750392"]],
                ts: "1796136104850",
                seq,
                pseq,
            },
        ],
        ts: 1796136104905,
    });

    test("keys and frames", () => {
        expect(bitgetAdapter.keyForSymbol("btc")).toBe("BTCUSDT");
        expect(bitgetAdapter.unsubscribeFrame(["BTCUSDT"])).toEqual({
            op: "unsubscribe",
            args: [arg],
        });
    });

    test("pseq must link to the last seq", () => {
        const { calls, ctx } = harness(["BTCUSDT"]);
        send(bitgetAdapter, ctx, book("snapshot", 0, 1094786647811));
        send(bitgetAdapter, ctx, book("update", 1094786647811, 1094786652656));
        send(bitgetAdapter, ctx, book("update", 1094786652656, 1094786656835));
        send(bitgetAdapter, ctx, book("update", 1094786660000, 1094786670000));
        expect(calls.map((call) => call[0])).toEqual([
            "snapshot",
            "delta",
            "delta",
            "resync",
        ]);
    });

    test("subscribe errors reject the arg; unsubscribe errors do not", () => {
        const { calls, ctx } = harness(["NOPEUSDT"]);

        const error = (op: string) => ({
            event: "error",
            arg: { ...arg, instId: "NOPEUSDT" },
            code: 30001,
            msg: "instType:SPOT,channel:books,instId:NOPEUSDT,precision:null doesn't exist",
            op,
        });

        send(bitgetAdapter, ctx, error("subscribe"));
        send(bitgetAdapter, ctx, error("unsubscribe"));
        send(bitgetAdapter, ctx, "pong");
        expect(calls.map((call) => call[0])).toEqual(["reject", "error"]);
        expect(calls[0]?.[1]).toBe("NOPEUSDT");
    });
});

describe("bybit", () => {
    const btc = "orderbook.50.BTCUSDT";

    const book = (type: string, u: number) => ({
        topic: btc,
        ts: 1,
        type,
        data: {
            s: "BTCUSDT",
            b: [["60571.3", "1"]],
            a: [["60571.4", "1"]],
            u,
            seq: 1,
        },
        cts: 1,
    });

    test("keys and frames", () => {
        expect(bybitAdapter.keyForSymbol("btc")).toBe(btc);
        expect(bybitAdapter.unsubscribeFrame([btc])).toEqual({
            op: "unsubscribe",
            args: [btc],
        });
    });

    test("snapshots reset (incl. u=1), u must grow by exactly 1", () => {
        const { calls, ctx } = harness([btc]);
        send(bybitAdapter, ctx, book("delta", 3)); // before snapshot
        send(bybitAdapter, ctx, book("snapshot", 10));
        send(bybitAdapter, ctx, book("delta", 11));
        send(bybitAdapter, ctx, book("delta", 11)); // duplicate
        send(bybitAdapter, ctx, book("snapshot", 1)); // service restart
        send(bybitAdapter, ctx, book("delta", 2));
        send(bybitAdapter, ctx, book("delta", 4)); // gap
        expect(kinds(calls)).toEqual([
            ["snapshot", btc, 10],
            ["delta", btc, 11],
            ["snapshot", btc, 1],
            ["delta", btc, 2],
            ["resync", btc, "update gap u=4 last=2"],
        ]);
    });

    test("a failed batch rejects the named topic and retries the rest", () => {
        const nope = "orderbook.50.NOPEUSDT";
        const eth = "orderbook.50.ETHUSDT";
        const { calls, ctx } = harness([btc, nope, eth]);

        const failed = Value.Parse(
            ReqIdSchema,
            bybitAdapter.subscribeFrame([btc, nope]),
        );

        const ok = Value.Parse(ReqIdSchema, bybitAdapter.subscribeFrame([eth]));
        expect(failed.req_id).not.toBe(ok.req_id);

        send(bybitAdapter, ctx, {
            success: true,
            ret_msg: "subscribe",
            conn_id: "c",
            req_id: ok.req_id,
            op: "subscribe",
        });
        send(bybitAdapter, ctx, {
            success: false,
            ret_msg: `Invalid symbol :[${nope}]`,
            conn_id: "c",
            req_id: failed.req_id,
            op: "subscribe",
        });
        send(bybitAdapter, ctx, {
            success: true,
            ret_msg: "pong",
            conn_id: "c",
            op: "ping",
        });
        expect(calls.map((call) => call.slice(0, 2))).toEqual([
            ["reject", nope],
            ["retry", btc],
        ]);
    });
});
