import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import type { Server, ServerWebSocket } from "bun";

import { subscribeFrame } from "./lbank";
import { LbankSocket } from "./lbank-socket";

type Peer = ServerWebSocket<{ id: number }>;

const BOOK = (pair: string): string =>
    JSON.stringify({ data: { s: pair, b: [["1", "2"]], a: [["3", "4"]] } });

/** Connections (by number, from 1) whose pings are never answered. */
let mute = new Set<number>();
let opened = 0;
let live = new Map<number, Peer>();
let received: string[] = [];
let server: Server<{ id: number }>;
let socket: LbankSocket;
let events: string[] = [];

const until = async (done: () => boolean): Promise<void> => {
    for (let i = 0; i < 400 && !done(); i += 1) await Bun.sleep(10);
    expect(done()).toBe(true);
};

const create = (openTimeoutMs?: number): LbankSocket =>
    new LbankSocket({
        url: `ws://localhost:${server.port}`,
        lateMs: 100,
        openTimeoutMs,
        onOpen: () => events.push("open"),
        onClose: () => events.push("close"),
        onFrame: (frame) =>
            events.push(frame.type === "depth" ? frame.pair : frame.type),
        log: { info() {}, error() {} },
    });

beforeEach(() => {
    mute = new Set();
    opened = 0;
    live = new Map();
    received = [];
    events = [];
    server = Bun.serve<{ id: number }>({
        port: 0,
        fetch(request, self) {
            opened += 1;

            return self.upgrade(request, { data: { id: opened } })
                ? undefined
                : new Response("not a socket", { status: 400 });
        },
        websocket: {
            open(peer) {
                live.set(peer.data.id, peer);
            },
            close(peer) {
                live.delete(peer.data.id);
            },
            message(peer, text) {
                const message = JSON.parse(String(text));

                if (message.op !== "ping") {
                    received.push(`${peer.data.id}:${message.op}`);

                    return;
                }

                if (mute.has(peer.data.id)) return;
                peer.send(JSON.stringify({ op: "pong", ts: message.ts }));
            },
        },
    });
    socket = create();
});

afterEach(async () => {
    socket.close();
    await server.stop(true);
});

describe("LbankSocket", () => {
    test("a late connection stays in use until its replacement is open", async () => {
        mute.add(1);
        socket.connect();
        await until(() => events.includes("open"));
        expect(socket.isResponsive()).toBe(false);

        live.get(1)?.send(BOOK("OLD_USDT"));
        await until(() => events.includes("OLD_USDT"));
        await until(() => opened === 2 && !live.has(1));

        live.get(2)?.send(BOOK("NEW_USDT"));
        await until(() => events.includes("NEW_USDT"));
        await until(() => socket.isResponsive());
        expect(events).toEqual(["open", "OLD_USDT", "open", "NEW_USDT"]);

        // The replaced connection must not come back (the connector waits 2 s).
        await Bun.sleep(2300);
        expect(opened).toBe(2);
        expect([...live.keys()]).toEqual([2]);
    });

    test("a connection the server closes is reported and opened again", async () => {
        socket.connect();
        await until(() => events.includes("open"));
        live.get(1)?.close();
        await until(() => events.length === 3);

        expect(events).toEqual(["open", "close", "open"]);
        expect(opened).toBe(2);
        socket.send(subscribeFrame(["BTC_USDT"], "t"));
        await until(() => received.length > 0);
        expect(received).toEqual(["2:sub"]);
    });

    test("a handshake that hangs is given up and tried again", async () => {
        let attempts = 0;

        const silent = Bun.listen({
            hostname: "localhost",
            port: 0,
            socket: {
                open() {
                    attempts += 1;
                },
                data() {},
            },
        });

        const hanging = new LbankSocket({
            url: `ws://localhost:${silent.port}`,
            openTimeoutMs: 100,
            onOpen() {},
            onClose() {},
            onFrame() {},
            log: { info() {}, error() {} },
        });

        hanging.connect();
        await until(() => attempts >= 3);
        hanging.close();
        const stoppedAt = attempts;
        await Bun.sleep(300);

        expect(attempts).toBe(stoppedAt);
        silent.stop(true);
    });

    test("nothing reconnects after close()", async () => {
        socket.connect();
        await until(() => events.includes("open"));
        socket.close();
        await until(() => live.size === 0);
        await Bun.sleep(2300);

        expect(opened).toBe(1);
        expect(events).toEqual(["open"]);
    });
});
