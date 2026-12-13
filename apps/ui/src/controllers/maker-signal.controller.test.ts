import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";

import type { PriceGapSignal } from "@arbitrator/lister/types";
import { Elysia } from "elysia";
import { websocket } from "elysia/websocket";

import { MakerSignalController } from "./maker-signal.controller";

const NOW = 1_765_600_000_000;

function gap(
    cmcId: number,
    sellExchangeId = 2,
    route: PriceGapSignal["route"] = "idr-idr",
): PriceGapSignal {
    const [buyCurrency, sellCurrency] = route.split("-") as [
        PriceGapSignal["buyExchange"]["baseCurrency"],
        PriceGapSignal["sellExchange"]["baseCurrency"],
    ];

    return {
        id: cmcId,
        cmcId,
        route,
        buyExchangeId: 1,
        sellExchangeId,
        buyExchangeSymbol: `COIN${cmcId}`,
        sellExchangeSymbol: `COIN${cmcId}`,
        buyPrice: 1000,
        sellPrice: 1010,
        buyUpdatedAt: NOW - 4_000,
        sellUpdatedAt: NOW - 9_000,
        gapPercentage: 0.01,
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
            cmcId,
            name: `Coin ${cmcId}`,
            symbol: `COIN${cmcId}`,
            logo: "",
        },
    };
}

let gaps = [gap(1)];
const app = new Elysia().use(websocket()).use(MakerSignalController);
let fetchMock: ReturnType<typeof spyOn<typeof globalThis, "fetch">>;

/** Every `/price-gap` request the controller made, newest last. */
function priceGapUrls(): URL[] {
    return fetchMock.mock.calls
        .map(
            ([input]) =>
                new URL(input instanceof Request ? input.url : String(input)),
        )
        .filter((url) => url.pathname === "/price-gap");
}

beforeAll(() => {
    // Exercise the real Eden read and WebSocket handler without live infra.
    const fakeFetch: typeof fetch = Object.assign(
        async (input: Parameters<typeof fetch>[0]) => {
            const url = new URL(
                input instanceof Request ? input.url : String(input),
            );
            if (url.pathname === "/price-gap") {
                // Mirror the lister: route filter first, then the limit.
                const routes = url.searchParams.getAll("route");
                const limit = Number(url.searchParams.get("limit") ?? 60);
                const filtered =
                    routes.length === 0
                        ? gaps
                        : gaps.filter((row) => routes.includes(row.route));
                return Response.json(filtered.slice(0, limit));
            }
            if (url.pathname === "/exchange")
                return Response.json({ data: [] });
            throw new Error(`Unexpected test request: ${url.pathname}`);
        },
        { preconnect: fetch.preconnect },
    );
    fetchMock = spyOn(globalThis, "fetch").mockImplementation(fakeFetch);
    return new Promise<void>((resolve) => {
        app.listen({ hostname: "127.0.0.1", port: 0 }, () => resolve());
    });
});

afterAll(async () => {
    await app.stop(true);
    fetchMock.mockRestore();
});

function connect(query = "") {
    const ws = new WebSocket(
        `ws://127.0.0.1:${app.server!.port}/maker-signals/ws${query ? `?${query}` : ""}`,
    );
    const messages: string[] = [];
    let notify: (() => void) | undefined;
    ws.addEventListener("message", (event) => {
        messages.push(String(event.data));
        notify?.();
    });

    return {
        ws,
        async next(): Promise<string> {
            if (messages.length === 0) {
                await new Promise<void>((resolve, reject) => {
                    const timer = setTimeout(
                        () => reject(new Error("Timed out waiting for push")),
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
        /** Skip frames until one satisfies `match` (stale room caches). */
        async until(match: (frame: string) => boolean): Promise<string> {
            for (let attempt = 0; attempt < 6; attempt += 1) {
                const frame = await this.next();
                if (match(frame)) return frame;
            }
            throw new Error("No matching frame");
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

test("the page labels the board and renders both last prices without volume", async () => {
    gaps = [gap(1)];
    const response = await app.handle(
        new Request("http://localhost/maker-signals"),
    );
    const html = await response.text();

    expect(response.status).toBe(200);
    expect(html).toContain("Not executable size");
    expect(html).toContain('id="maker-card-1-1-2"');
    expect(html).toContain('<span class="sr-only"> last price</span>');
    expect(html).toContain("1.00 %");
    expect(html).toContain(`data-age-at="${NOW - 4_000}"`);
    expect(html).toContain(`data-age-at="${NOW - 9_000}"`);
    expect(html.toLowerCase()).not.toContain("volume");
    // Default window is 5 minutes, and it is the socket's initial channel.
    expect(html).toContain("/maker-signals/ws?maxAge=5m");
    expect(priceGapUrls().at(-1)?.searchParams.get("maxAgeMs")).toBe("300000");
});

test("live updates diff cards and only resend the board on empty transitions", async () => {
    gaps = [gap(1)];
    const client = connect("maxAge=15m");
    try {
        const snapshot = await client.until((frame) =>
            frame.includes('id="maker-card-1-1-2"'),
        );
        expect(snapshot).toContain(
            'hx-target="#maker-board" hx-swap="innerHTML"',
        );
        expect(snapshot).toContain('id="maker-list"');

        gaps = [gap(1), gap(2, 3)];
        const addition = await client.next();
        expect(addition).toContain('id="maker-card-2-1-3"');
        expect(addition).toContain(
            'hx-target="#maker-list" hx-swap="beforeend"',
        );
        expect(addition).not.toContain('hx-target="#maker-board"');

        // A newer trade on one side morphs only that card.
        gaps = gaps.map((row) =>
            row.cmcId === 1
                ? { ...row, buyPrice: 990, buyUpdatedAt: NOW }
                : row,
        );
        const update = await client.next();
        expect(update).toContain(
            'hx-target="#maker-card-1-1-2" hx-swap="outerMorph"',
        );
        expect(update).not.toContain('id="maker-card-2-1-3"');

        gaps = [gap(2, 3)];
        const removal = await client.next();
        expect(removal).toContain(
            'hx-target="#maker-card-1-1-2" hx-swap="delete"',
        );

        gaps = [];
        const empty = await client.next();
        expect(empty).toContain('hx-target="#maker-board" hx-swap="innerHTML"');
        expect(empty).toContain("No last-price gaps");
        expect(empty).not.toContain('id="maker-list"');
    } finally {
        await client.close();
    }
}, 10000);

test("an unchanged board sends nothing: card HTML does not depend on the clock", async () => {
    gaps = [gap(7)];
    const client = connect("maxAge=1h");
    try {
        await client.until((frame) => frame.includes('id="maker-card-7-1-2"'));
        // Several ticks pass with the same rows; no frame may arrive.
        await expect(client.next()).rejects.toThrow("Timed out");
    } finally {
        await client.close();
    }
}, 10000);

test("max age is part of the channel and reaches the lister as maxAgeMs", async () => {
    gaps = [gap(3)];
    const client = connect("maxAge=1m");
    try {
        await client.until((frame) => frame.includes('id="maker-card-3-1-2"'));
        expect(
            priceGapUrls().some(
                (url) => url.searchParams.get("maxAgeMs") === "60000",
            ),
        ).toBe(true);

        // Switching the window moves the socket to another room, which
        // resends its full board.
        client.ws.send(JSON.stringify({ maxAge: "1h" }));
        const switched = await client.until((frame) =>
            frame.includes('hx-target="#maker-board"'),
        );
        expect(switched).toContain('id="maker-card-3-1-2"');
        expect(
            priceGapUrls().some(
                (url) => url.searchParams.get("maxAgeMs") === "3600000",
            ),
        ).toBe(true);
    } finally {
        await client.close();
    }

    // An unknown window falls back to the 5-minute default.
    const fallback = connect("maxAge=2d");
    try {
        await fallback.until((frame) => frame.includes("maker-card-3-1-2"));
        expect(
            priceGapUrls().some(
                (url) => url.searchParams.get("maxAgeMs") === "300000",
            ),
        ).toBe(true);
    } finally {
        await fallback.close();
    }

    for (const url of priceGapUrls()) {
        expect(url.searchParams.get("limit")).toBe("60");
        expect(url.searchParams.get("order")).toBe("desc");
    }
}, 10000);

test("route subscriptions only stream the selected routes", async () => {
    gaps = [gap(10, 2, "idr-usdt"), gap(11, 2, "idr-idr")];

    const routeD = connect("maxAge=5m&route=idr-idr");
    try {
        const frame = await routeD.until((value) =>
            value.includes('id="maker-card-11-1-2"'),
        );
        expect(frame).not.toContain('id="maker-card-10-1-2"');

        routeD.ws.send(JSON.stringify({ maxAge: "5m", route: ["idr-usdt"] }));
        const switched = await routeD.until((value) =>
            value.includes('id="maker-card-10-1-2"'),
        );
        expect(switched).not.toContain('id="maker-card-11-1-2"');
    } finally {
        await routeD.close();
    }
}, 10000);
