import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";

import type { OpportunitySignal } from "@arbitrator/lister/types";
import { Elysia } from "elysia";
import { websocket } from "elysia/websocket";
import { Type } from "typebox";
import { Value } from "typebox/value";

import { SignalController } from "./signal.controller";

function signal(
    cmcId: number,
    sellExchangeId = 2,
    route: OpportunitySignal["route"] = "usdt-usdt",
): OpportunitySignal {
    // SAFETY: every route is `<buy>-<sell>` of two base currencies.
    const [buyCurrency, sellCurrency] = route.split("-") as [
        OpportunitySignal["buyExchange"]["baseCurrency"],
        OpportunitySignal["sellExchange"]["baseCurrency"],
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

let signals = [signal(1)];
const app = new Elysia().use(websocket()).use(SignalController);
let fetchMock: ReturnType<typeof spyOn<typeof globalThis, "fetch">>;

beforeAll(() => {
    // Exercise the real Eden read and WebSocket handler without live infra.
    const fakeFetch: typeof fetch = Object.assign(
        async (input: Parameters<typeof fetch>[0]) => {
            const url = new URL(
                input instanceof Request ? input.url : String(input),
            );

            if (url.pathname === "/opportunity") {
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

type CardMetrics = {
    buyPrice: string;
    sellPrice: string;
    profitPercentage: string;
    profitVolume: string;
    buyVolume: string;
    sellVolume: string;
    rawProfitPercentage: number;
    rawProfitVolume: number;
};

type SignalFrame =
    | { type: "full"; html: string }
    | {
          type: "diff";
          added: string[];
          updated: Array<
              | { id: string; html: string }
              | { id: string; metrics: CardMetrics }
          >;
          removed: string[];
      };

const FullFrameSchema = Type.Object({
    type: Type.Literal("full"),
    html: Type.String(),
});

const CardMetricsSchema = Type.Object({
    buyPrice: Type.String(),
    sellPrice: Type.String(),
    profitPercentage: Type.String(),
    profitVolume: Type.String(),
    buyVolume: Type.String(),
    sellVolume: Type.String(),
    rawProfitPercentage: Type.Number(),
    rawProfitVolume: Type.Number(),
});

const DiffFrameSchema = Type.Object({
    type: Type.Literal("diff"),
    added: Type.Array(Type.String()),
    updated: Type.Array(
        Type.Union([
            Type.Object({ id: Type.String(), html: Type.String() }),
            Type.Object({ id: Type.String(), metrics: CardMetricsSchema }),
        ]),
    ),
    removed: Type.Array(Type.String()),
});

function parseFrame(raw: string): SignalFrame {
    const value: unknown = JSON.parse(raw);

    if (Value.Check(FullFrameSchema, value)) return value;

    if (Value.Check(DiffFrameSchema, value)) return value;
    throw new Error(`Unexpected signal frame: ${raw.slice(0, 120)}`);
}

/** Buffer pushes, including the initial snapshot sent immediately on open. */
function connect(query = "orderBy=profitPercentage") {
    const ws = new WebSocket(
        `ws://127.0.0.1:${app.server!.port}/signals/ws?${query}`,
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

test("live updates push diff frames for only changed cards", async () => {
    signals = [signal(1)];
    const client = connect();

    try {
        const snapshot = parseFrame(await client.next());

        expect(snapshot.type).toBe("full");

        if (snapshot.type !== "full") throw new Error("expected full");

        expect(snapshot.html).toContain('id="signal-list"');
        expect(snapshot.html).toContain('id="signal-card-1-1-2"');
        expect(snapshot.html).not.toContain('id="signal-card-2-1-3"');

        // A newly started exchange supplies a new profitable leg while the
        // board is already non-empty. The new card has no DOM target yet.
        signals = [signal(1), signal(2, 3)];
        const push = parseFrame(await client.next());

        expect(push.type).toBe("diff");

        if (push.type !== "diff") throw new Error("expected diff");
        expect(push.added.join("")).toContain('id="signal-card-2-1-3"');
        expect(push.updated).toHaveLength(0);
        expect(push.removed).toHaveLength(0);

        // Normal market updates can also make a previously absent coin enter.
        signals = [...signals, signal(3)];
        const addition = parseFrame(await client.next());

        expect(addition.type).toBe("diff");

        if (addition.type !== "diff") throw new Error("expected diff");
        expect(addition.added.join("")).toContain('id="signal-card-3-1-2"');
        expect(addition.updated).toHaveLength(0);

        // Existing cards update individually; unchanged ones stay put.
        signals = signals.map((value) =>
            value.cmcId === 1 ? { ...value, buyPrice: 9 } : value,
        );
        const update = parseFrame(await client.next());

        expect(update.type).toBe("diff");

        if (update.type !== "diff") throw new Error("expected diff");
        expect(update.updated).toHaveLength(1);
        expect(update.updated[0]?.id).toBe("signal-card-1-1-2");
        expect(update.updated[0] && "metrics" in update.updated[0]).toBe(true);
        expect(update.added).toHaveLength(0);
        expect(update.removed).toHaveLength(0);

        // Top-60 turnover: one card enters while another leaves, with no
        // empty/non-empty transition to force a full board replacement.
        signals = [signal(3), signal(4)];
        const turnover = parseFrame(await client.next());

        expect(turnover.type).toBe("diff");

        if (turnover.type !== "diff") throw new Error("expected diff");
        expect(turnover.added.join("")).toContain('id="signal-card-4-1-2"');
        expect(turnover.removed).toContain("signal-card-1-1-2");
        expect(turnover.removed).toContain("signal-card-2-1-3");

        signals = [];
        const empty = parseFrame(await client.next());

        expect(empty.type).toBe("full");

        if (empty.type !== "full") throw new Error("expected full");
        expect(empty.html).toContain("No profitable signals");
        expect(empty.html).not.toContain('id="signal-list"');

        signals = [signal(5)];
        const repopulated = parseFrame(await client.next());

        expect(repopulated.type).toBe("full");

        if (repopulated.type !== "full") throw new Error("expected full");
        expect(repopulated.html).toContain('id="signal-list"');
        expect(repopulated.html).toContain('id="signal-card-5-1-2"');
    } finally {
        await client.close();
    }
}, 10000);

test("joining, reconnecting and switching streams resync the full board", async () => {
    signals = [signal(5)];
    const first = connect();

    try {
        const snapshot = await first.next();
        const frame = parseFrame(snapshot);

        expect(frame.type).toBe("full");

        if (frame.type !== "full") throw new Error("expected full");
        expect(frame.html).toContain('id="signal-card-5-1-2"');

        const second = connect();

        try {
            expect(await second.next()).toBe(snapshot);
        } finally {
            await second.close();
        }

        first.ws.send(JSON.stringify({ orderBy: "profitVolume" }));
        expect(await first.next()).toBe(snapshot);
        first.ws.send(JSON.stringify({ orderBy: "profitPercentage" }));
        expect(await first.next()).toBe(snapshot);
    } finally {
        await first.close();
    }
});

test("route subscriptions only stream the selected routes", async () => {
    signals = [signal(10, 2, "idr-usdt"), signal(11, 2, "usdt-usdt")];

    const routeA = connect("orderBy=profitPercentage&route=idr-usdt");

    try {
        let frame = await routeA.next();

        // The first frame can still be the previous test's cache; wait for the
        // routed refresh to carry the route-A card.
        for (
            let attempt = 0;
            attempt < 5 && !frame.includes("signal-card-10-1-2");
            attempt += 1
        ) {
            frame = await routeA.next();
        }

        expect(frame).toContain("signal-card-10-1-2");
        expect(frame).not.toContain("signal-card-11-1-2");
    } finally {
        await routeA.close();
    }

    const all = connect();

    try {
        let frame = await all.next();

        for (
            let attempt = 0;
            attempt < 5 && !frame.includes("signal-card-11-1-2");
            attempt += 1
        ) {
            frame = await all.next();
        }

        expect(frame).toContain("signal-card-10-1-2");
        expect(frame).toContain("signal-card-11-1-2");

        // Switching the route selection replaces the whole board, so no card
        // from the previous selection survives.
        all.ws.send(
            JSON.stringify({
                orderBy: "profitPercentage",
                route: ["usdt-usdt"],
            }),
        );
        const switched = parseFrame(await all.next());

        expect(switched.type).toBe("full");

        if (switched.type !== "full") throw new Error("expected full");
        expect(switched.html).toContain('id="signal-card-11-1-2"');
        expect(switched.html).not.toContain('id="signal-card-10-1-2"');
    } finally {
        await all.close();
    }

    // The board cap is always 60, filtered or not.
    const opportunityUrls = fetchMock.mock.calls
        .map(
            ([input]) =>
                new URL(input instanceof Request ? input.url : String(input)),
        )
        .filter((url) => url.pathname === "/opportunity");

    expect(opportunityUrls.length).toBeGreaterThan(0);

    for (const url of opportunityUrls) {
        expect(url.searchParams.get("limit")).toBe("60");
    }
}, 10000);
