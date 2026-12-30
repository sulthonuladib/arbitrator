import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";

import type { OpportunityVolumeSignal } from "@arbitrator/lister/types";
import { Elysia } from "elysia";
import { websocket } from "elysia/websocket";
import { Value } from "typebox/value";

import {
    CatalogSchema,
    type DiffFrame,
    type Frame,
    FrameSchema,
    type FullFrame,
    type Signal,
    type SignalExchange,
    signalId,
    SnapshotSchema,
    type Subscribe,
} from "../views/pages/signal-frames";
import { SignalController } from "./signal.controller";

function signal(
    cmcId: number,
    sellExchangeId = 2,
    route: OpportunityVolumeSignal["route"] = "usdt-usdt",
): OpportunityVolumeSignal {
    // SAFETY: every route is `<buy>-<sell>` of two base currencies.
    const [buyCurrency, sellCurrency] = route.split("-") as [
        OpportunityVolumeSignal["buyExchange"]["baseCurrency"],
        OpportunityVolumeSignal["sellExchange"]["baseCurrency"],
    ];

    return {
        cmcId,
        route,
        buyExchangeId: 1,
        sellExchangeId,
        buyExchangeSymbol: `COIN${cmcId}`,
        sellExchangeSymbol: `COIN${cmcId}`,
        buyPrice: 10,
        sellPrice: 11,
        buyVolume: 100,
        sellVolume: 100,
        profitPercentage: 10,
        profitVolume: 100,
        profits: [50, 100, null, null, null, null],
        openedAt: Date.now() - 125_000,
        buyExchange: {
            id: 1,
            name: "Buy exchange",
            slug: "buy",
            logo: "",
            baseCurrency: buyCurrency,
        },
        sellExchange: {
            id: sellExchangeId,
            name: "Sell exchange",
            slug: `sell-${sellExchangeId}`,
            logo: "",
            baseCurrency: sellCurrency,
        },
        coin: {
            id: cmcId,
            cmcId,
            name: `Coin ${cmcId}`,
            symbol: `COIN${cmcId}`,
            logo: "",
        },
    };
}

/** The old search knows less about a signal. */
function toOldSignal(from: OpportunityVolumeSignal) {
    const old: Partial<OpportunityVolumeSignal> = { ...from };
    delete old.profits;
    delete old.openedAt;

    return old;
}

const exchange: SignalExchange = {
    id: 1,
    name: "Buy exchange",
    slug: "buy",
    logo: "/buy.png",
    baseCurrency: "usdt",
};

/** Pages get new numbers every second; ten times that here, to not wait. */
const REFRESH_INTERVAL = 1000;
const SPEED = 10;
const TICK = REFRESH_INTERVAL / SPEED;

let signals = [signal(1)];
const app = new Elysia().use(websocket()).use(SignalController);
let fetchMock: ReturnType<typeof spyOn<typeof globalThis, "fetch">>;
let intervalMock: ReturnType<typeof spyOn<typeof globalThis, "setInterval">>;

beforeAll(() => {
    // Exercise the real Eden read and WebSocket handler without live infra.
    const fakeFetch: typeof fetch = Object.assign(
        async (input: Parameters<typeof fetch>[0]) => {
            const url = new URL(
                input instanceof Request ? input.url : String(input),
            );

            if (url.pathname.startsWith("/opportunity")) {
                // Mirror the real lister: route filter first, then the global
                // limit (60 by default).
                const routes = url.searchParams.getAll("route");
                const limit = Number(url.searchParams.get("limit") ?? 60);

                const filtered =
                    routes.length === 0
                        ? signals
                        : signals.filter((signal) =>
                              routes.includes(signal.route),
                          );

                const found = filtered.slice(0, limit);

                return Response.json(
                    url.pathname === "/opportunity/volume"
                        ? { computedAt: 1, sizes: [], signals: found }
                        : found.map(toOldSignal),
                );
            }

            if (url.pathname === "/exchange")
                // The lister knows more about an exchange than a card shows.
                return Response.json({
                    data: [{ ...exchange, isActive: true, websiteUrl: "x" }],
                });
            throw new Error(`Unexpected test request: ${url.pathname}`);
        },
        { preconnect: fetch.preconnect },
    );

    fetchMock = spyOn(globalThis, "fetch").mockImplementation(fakeFetch);

    const realSetInterval = globalThis.setInterval;

    const fastSetInterval: typeof setInterval = Object.assign(
        (handler: () => void, delay = 0) =>
            realSetInterval(handler, delay / SPEED),
        realSetInterval,
    );

    intervalMock = spyOn(globalThis, "setInterval").mockImplementation(
        fastSetInterval,
    );

    return new Promise<void>((resolve) => {
        app.listen({ hostname: "127.0.0.1", port: 0 }, () => resolve());
    });
});

afterAll(async () => {
    await app.stop(true);
    fetchMock.mockRestore();
    intervalMock.mockRestore();
});

function parseFrame(raw: string): Frame {
    const value: unknown = JSON.parse(raw);

    if (Value.Check(FrameSchema, value)) return value;
    throw new Error(`Unexpected signal frame: ${raw.slice(0, 120)}`);
}

function full(raw: string): FullFrame {
    const frame = parseFrame(raw);

    if (frame.type !== "full") throw new Error("expected a full frame");

    return frame;
}

function diff(raw: string): DiffFrame {
    const frame = parseFrame(raw);

    if (frame.type !== "diff") throw new Error("expected a diff frame");

    return frame;
}

/** Every key anywhere in a message. */
const keysOf = (raw: string) => new Set(raw.match(/"\w+"(?=:)/g));

const ids = (list: Signal[]) => list.map(signalId);

const list = (
    routes: string[] = [],
    orderBy: Subscribe["lists"][number]["orderBy"] = "profitPercentage",
) => ({ orderBy, routes, volume: "best", minimumProfit: 50_000 });

/** Subscribe to these lists and buffer what the server pushes. */
function connect(lists: Subscribe["lists"] = [list()]) {
    const ws = new WebSocket(`ws://127.0.0.1:${app.server!.port}/signals/ws`);

    const messages: string[] = [];
    let notify: (() => void) | undefined;

    const subscribe = (next: Subscribe["lists"]) => {
        ws.send(JSON.stringify({ lists: next }));
    };

    ws.addEventListener("open", () => subscribe(lists));
    ws.addEventListener("message", (event) => {
        messages.push(String(event.data));
        notify?.();
    });

    return {
        subscribe,
        /** Everything pushed and not yet read. */
        pending: messages,
        async next(): Promise<string> {
            if (messages.length === 0) {
                await new Promise<void>((resolve, reject) => {
                    const timer = setTimeout(
                        () =>
                            reject(
                                new Error("Timed out waiting for signal push"),
                            ),
                        2000,
                    );

                    notify = () => {
                        clearTimeout(timer);
                        notify = undefined;
                        resolve();
                    };
                });
            }

            return messages.shift()!;
        },
        async close() {
            if (ws.readyState === WebSocket.CLOSED) return;

            const closed = new Promise<void>((resolve) => {
                ws.addEventListener("close", () => resolve(), { once: true });
            });

            ws.close();
            await closed;
        },
    };
}

test("live updates only carry what changed", async () => {
    signals = [signal(1)];
    const client = connect();

    try {
        const snapshot = full(await client.next());

        expect(snapshot.channel).toBe("profitPercentage|*|best|50000");
        expect(ids(snapshot.signals)).toEqual(["1-1-2"]);

        // A newly started exchange supplies a new profitable leg.
        signals = [signal(1), signal(2, 3)];
        const push = diff(await client.next());

        expect(ids(push.added)).toEqual(["2-1-3"]);
        expect(push.updated).toEqual([]);
        expect(push.removed).toEqual([]);

        // Only the numbers that moved are sent, not the whole signal.
        signals = [{ ...signal(1), buyPrice: 9 }, signal(2, 3)];
        const update = diff(await client.next());

        expect(update.updated).toEqual([{ id: "1-1-2", buyPrice: 9 }]);
        expect(update.added).toEqual([]);
        expect(update.removed).toEqual([]);

        // Anything else about a known signal means drawing its card again.
        signals = [{ ...signal(1), buyExchangeSymbol: "XCOIN" }, signal(2, 3)];
        const renamed = diff(await client.next());

        expect(renamed.added.map((item) => item.buyExchangeSymbol)).toEqual([
            "XCOIN",
        ]);
        expect(renamed.updated).toEqual([]);

        // Top-60 turnover: one signal enters while the others leave.
        signals = [signal(4)];
        const turnover = diff(await client.next());

        expect(ids(turnover.added)).toEqual(["4-1-2"]);
        expect(turnover.removed).toEqual(["1-1-2", "2-1-3"]);

        signals = [];
        expect(diff(await client.next()).removed).toEqual(["4-1-2"]);

        // Nothing changed, so nothing is sent.
        await Bun.sleep(TICK * 3);
        expect(client.pending).toEqual([]);
        expect(intervalMock.mock.calls.at(-1)?.[1]).toBe(REFRESH_INTERVAL);
    } finally {
        await client.close();
    }
});

test("a page is told about each coin once, and never about exchanges", async () => {
    signals = [signal(50), signal(50, 3), signal(51)];
    const client = connect();

    try {
        const raw = await client.next();
        const coins = full(raw).coins;

        expect(coins).toEqual([
            { id: 50, cmcId: 50, name: "Coin 50", symbol: "COIN50" },
            { id: 51, cmcId: 51, name: "Coin 51", symbol: "COIN51" },
        ]);
        expect(keysOf(raw)).not.toContain('"logo"');
        expect(keysOf(raw)).not.toContain('"buyExchange"');

        // A coin that leaves and comes back is still known.
        signals = [signal(51)];
        expect(diff(await client.next()).coins).toEqual([]);
        signals = [signal(50), signal(51), signal(52)];
        const back = diff(await client.next());

        expect(ids(back.added)).toEqual(["50-1-2", "52-1-2"]);
        expect(back.coins.map((coin) => coin.cmcId)).toEqual([52]);

        // Another list of the same page shares what the page knows.
        client.subscribe([list(), list(["usdt-usdt"])]);
        const joined = full(await client.next());

        expect(joined.signals).toHaveLength(3);
        expect(joined.coins).toEqual([]);
    } finally {
        await client.close();
    }
});

test("digits that no card shows are neither sent nor an update", async () => {
    const precise = {
        ...signal(60),
        buyPrice: 1531.99214,
        buyVolume: 2_916_922.2973968,
        profitPercentage: 0.061881785283474086,
    };

    signals = [precise];
    const client = connect();

    try {
        expect(full(await client.next()).signals[0]).toMatchObject({
            buyPrice: 1532,
            buyVolume: 2_916_922,
            profitPercentage: 0.0619,
        });

        signals = [{ ...precise, buyPrice: 1531.99215 }];
        await Bun.sleep(TICK * 3);
        expect(client.pending).toEqual([]);
    } finally {
        await client.close();
    }
});

test("one socket carries every list of the page", async () => {
    signals = [signal(10, 2, "idr-usdt"), signal(11, 2, "usdt-usdt")];
    const client = connect([list(["idr-usdt"]), list(["usdt-usdt"])]);

    try {
        const frames = [full(await client.next()), full(await client.next())];

        const boards = new Map(
            frames.map((frame) => [frame.channel, ids(frame.signals)]),
        );

        expect(boards).toEqual(
            new Map([
                ["profitPercentage|idr-usdt|best|50000", ["10-1-2"]],
                ["profitPercentage|usdt-usdt|best|50000", ["11-1-2"]],
            ]),
        );

        // Only the list on that route hears about it.
        signals = [...signals, signal(12, 2, "usdt-usdt")];
        const push = diff(await client.next());

        expect(push.channel).toBe("profitPercentage|usdt-usdt|best|50000");
        expect(ids(push.added)).toEqual(["12-1-2"]);

        // Changing one list resyncs that one and leaves the other running.
        client.subscribe([list(["idr-usdt"]), list(["usdt-usdt", "usdt-idr"])]);
        const switched = full(await client.next());

        expect(switched.channel).toBe(
            "profitPercentage|usdt-idr,usdt-usdt|best|50000",
        );
        expect(ids(switched.signals)).toEqual(["11-1-2", "12-1-2"]);
        await Bun.sleep(TICK * 2);
        expect(client.pending).toEqual([]);
    } finally {
        await client.close();
    }

    // The board cap is always 60, filtered or not.
    const opportunityUrls = fetchMock.mock.calls
        .map(
            ([input]) =>
                new URL(input instanceof Request ? input.url : String(input)),
        )
        .filter((url) => url.pathname === "/opportunity/volume");

    expect(opportunityUrls.length).toBeGreaterThan(0);

    for (const url of opportunityUrls) {
        expect(url.searchParams.get("limit")).toBe("60");
    }
});

test("each list asks for its own search and minimum profit", async () => {
    signals = [signal(80)];
    const calls = fetchMock.mock.calls.length;

    const client = connect([
        { ...list(), minimumProfit: 20_000 },
        { ...list(), volume: "old", minimumProfit: 0 },
        // Not something the page offers: the defaults take its place.
        { ...list(), volume: "2000000", minimumProfit: 7 },
    ]);

    try {
        const frames = [
            full(await client.next()),
            full(await client.next()),
            full(await client.next()),
        ];

        const byChannel = new Map(
            frames.map((frame) => [frame.channel, frame.signals[0]]),
        );

        expect(byChannel.get("profitPercentage|*|best|20000")).toMatchObject({
            openFor: 120,
        });
        expect(byChannel.get("profitPercentage|*|old|0")).toMatchObject({
            openFor: null,
        });
        expect(byChannel.has("profitPercentage|*|best|50000")).toBe(true);
    } finally {
        await client.close();
    }

    const asked = fetchMock.mock.calls
        .slice(calls)
        .map(
            ([input]) =>
                new URL(input instanceof Request ? input.url : String(input)),
        );

    expect(
        asked.some(
            (url) =>
                url.pathname === "/opportunity/volume" &&
                url.searchParams.get("volume") === "best" &&
                url.searchParams.get("minimumProfit") === "20000",
        ),
    ).toBe(true);
    expect(asked.some((url) => url.pathname === "/opportunity")).toBe(true);
});

test("a second page joining a channel gets its current signals", async () => {
    signals = [signal(5)];
    const first = connect();

    try {
        const snapshot = await first.next();
        const second = connect();

        try {
            expect(await second.next()).toBe(snapshot);
        } finally {
            await second.close();
        }
    } finally {
        await first.close();
    }
});

test("a socket leaves its old channels, and closing stops polling", async () => {
    signals = [signal(30)];
    const client = connect([list(["usdt-usdt"])]);

    try {
        await client.next();
        client.subscribe([list(["usdt-idr", "usdt-usdt"])]);
        await client.next();

        // Both channels hold this route: only the current one may report it.
        signals = [...signals, signal(31)];
        await Bun.sleep(TICK * 3);
        expect(client.pending.map((raw) => diff(raw).channel)).toEqual([
            "profitPercentage|usdt-idr,usdt-usdt|best|50000",
        ]);
    } finally {
        await client.close();
    }

    await Bun.sleep(TICK);
    const calls = fetchMock.mock.calls.length;
    await Bun.sleep(TICK * 3);
    expect(fetchMock.mock.calls.length).toBe(calls);
});

test("a malformed subscription changes nothing", async () => {
    signals = [signal(40)];
    const client = connect();

    try {
        await client.next();
        client.subscribe(Array.from({ length: 5 }, () => list(["idr-idr"])));
        signals = [...signals, signal(41)];
        expect(diff(await client.next()).channel).toBe(
            "profitPercentage|*|best|50000",
        );
    } finally {
        await client.close();
    }
});

async function page(query: string, headers: Record<string, string> = {}) {
    const response = await app.handle(
        new Request(`http://localhost/signals${query}`, { headers }),
    );

    return response.text();
}

const occurrences = (html: string, text: string) => html.split(text).length - 1;

/** The signals the page hands to the browser, per list. */
function snapshots(html: string): string[][] {
    return html
        .matchAll(/data-signal-snapshot="true">(.*?)<\/script>/gs)
        .map(([, json = ""]) =>
            ids(Value.Parse(SnapshotSchema, JSON.parse(json))),
        )
        .toArray();
}

/** What the signals in a page refer to. */
function catalog(html: string) {
    const [, json = ""] =
        /data-signal-catalog="true">(.*?)<\/script>/s.exec(html) ?? [];

    return Value.Parse(CatalogSchema, JSON.parse(json));
}

test("the page holds each exchange and coin once, for all its lists", async () => {
    signals = [signal(70, 2, "idr-usdt"), signal(70), signal(71)];
    const html = await page("?panes=2&route=idr-usdt&route2=usdt-usdt");

    expect(catalog(html)).toEqual({
        exchanges: [exchange],
        coins: [
            { id: 70, cmcId: 70, name: "Coin 70", symbol: "COIN70" },
            { id: 71, cmcId: 71, name: "Coin 71", symbol: "COIN71" },
        ],
    });
});

test("a page can load the exchanges again", async () => {
    const response = await app.handle(
        new Request("http://localhost/signals/exchanges"),
    );

    expect(await response.json()).toEqual([exchange]);
});

test("no query opens routes A, B and D beside C", async () => {
    signals = [
        signal(24, 2, "idr-usdt"),
        signal(25, 2, "usdt-usdt"),
        signal(26, 2, "idr-idr"),
    ];
    const html = await page("");

    expect(html).toContain("data-signal-split=");
    expect(html).toContain("data-fill-screen");
    expect(snapshots(html)).toEqual([["24-1-2", "26-1-2"], ["25-1-2"]]);
});

test("one list has its own filter buttons in the navbar", async () => {
    signals = [signal(20)];
    const html = await page("?panes=1");

    expect(occurrences(html, "data-signal-pane=")).toBe(1);
    expect(occurrences(html, "data-signal-controls=")).toBe(1);
    expect(html).not.toContain("data-signal-split=");
    expect(html).not.toContain("data-fill-screen");
    expect(html).not.toContain("data-signal-menu=");
    expect(snapshots(html)).toEqual([["20-1-2"]]);
});

test("each split list has a menu in the navbar and its own signals", async () => {
    signals = [signal(21, 2, "idr-usdt"), signal(22, 2, "usdt-usdt")];
    const html = await page("?panes=2&route=idr-usdt&route2=usdt-usdt&size=62");
    const [navbar = ""] = html.split('id="main-content"');

    for (const id of ["signal-controls-1", "signal-controls-2"]) {
        expect(navbar).toContain(`<form id="${id}"`);
        expect(html).toContain(`data-signal-pane="${id}"`);
    }

    expect(occurrences(navbar, "data-signal-menu=")).toBe(2);
    expect(occurrences(navbar, "data-signal-close=")).toBe(2);
    expect(html).toContain("flex-grow:62");
    expect(snapshots(html)).toEqual([["21-1-2"], ["22-1-2"]]);
});

test("a coin's name cannot break out of the page's data", async () => {
    const hostile = signal(27);
    hostile.coin.name = "</script><script>alert(1)</script>";
    signals = [hostile];
    const html = await page("?panes=1");

    expect(html).not.toContain("alert(1)</script>");
    expect(catalog(html).coins[0]?.name).toBe(hostile.coin.name);
    expect(snapshots(html)).toEqual([["27-1-2"]]);
});

test("splitting swaps the navbar's filters out with the page", async () => {
    signals = [signal(23)];
    const html = await page("?panes=4", { "HX-Request": "true" });

    expect(html).not.toContain("<html");
    expect(html).toContain('id="page-toolbar"');
    expect(html).toContain("hx-swap-oob");
    expect(occurrences(html, "data-signal-controls=")).toBe(4);
    // Four is the limit, so there is nothing left to split.
    expect(html).toMatch(/<button id="signal-split"[^>]* disabled/);
});
