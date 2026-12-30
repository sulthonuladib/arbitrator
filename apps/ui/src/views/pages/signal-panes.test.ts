import { describe, expect, test } from "bun:test";

import {
    addPane,
    channelOf,
    closePane,
    isSignalRoute,
    paneParams,
    parsePanes,
    parseRoutes,
    resizePair,
    routeFilter,
    SIGNAL_ROUTES,
    type SignalPane,
    type SignalRoute,
} from "./signal-panes";

const panesOf = (query: string) => parsePanes(new URLSearchParams(query));

const pane = (values: Partial<SignalPane> = {}): SignalPane => ({
    orderBy: "profitPercentage",
    volume: "best",
    minimumProfit: 50_000,
    hide: [],
    routes: [],
    size: 50,
    muted: false,
    ...values,
});

describe("parseRoutes", () => {
    test("no param means every route", () => {
        expect(parseRoutes([])).toEqual([]);
    });

    test("keeps the requested routes in the canonical order", () => {
        expect(parseRoutes(["usdt-usdt", "idr-usdt"])).toEqual([
            "idr-usdt",
            "usdt-usdt",
        ]);
    });

    test("drops unknown keys instead of failing", () => {
        expect(parseRoutes(["idr-idr", "idr-usd", ""])).toEqual(["idr-idr"]);
    });

    test("dedupes repeated params", () => {
        expect(parseRoutes(["usdt-idr", "usdt-idr"])).toEqual(["usdt-idr"]);
    });

    test("all four routes round-trip", () => {
        const all = SIGNAL_ROUTES.map((route) => route.key);
        expect(parseRoutes(all)).toEqual(all);
    });
});

describe("SIGNAL_ROUTES", () => {
    test("route D is IDR to IDR", () => {
        expect(SIGNAL_ROUTES).toContainEqual({
            key: "idr-idr",
            letter: "D",
            label: "IDR → IDR",
        });
    });
});

describe("isSignalRoute", () => {
    test("accepts the four keys only", () => {
        const keys: SignalRoute[] = [
            "idr-usdt",
            "usdt-idr",
            "usdt-usdt",
            "idr-idr",
        ];

        for (const key of keys) expect(isSignalRoute(key)).toBe(true);

        for (const other of ["IDR-USDT", "idr_usdt", "usdt", ""]) {
            expect(isSignalRoute(other)).toBe(false);
        }
    });
});

describe("routeFilter", () => {
    test("all four routes is the same as no filter", () => {
        expect(routeFilter(SIGNAL_ROUTES.map((route) => route.key))).toEqual(
            [],
        );
        expect(routeFilter(["usdt-usdt"])).toEqual(["usdt-usdt"]);
    });
});

describe("searches", () => {
    test("a link to a fixed volume opens the best one", () => {
        expect(panesOf("volume=5000000&min=20000")).toEqual([
            pane({ minimumProfit: 20_000 }),
        ]);
        expect(panesOf("volume=old")).toEqual([pane({ volume: "old" })]);
    });

    test("lists of another search or minimum profit do not share signals", () => {
        const channels = [
            pane(),
            pane({ volume: "old" }),
            pane({ minimumProfit: 0 }),
        ].map(channelOf);

        expect(new Set(channels).size).toBe(3);
    });
});

describe("panes in the URL", () => {
    test("a link from before the split is one pane", () => {
        expect(
            panesOf("orderBy=profitVolume&hide=pintu&route=usdt-usdt"),
        ).toEqual([
            pane({
                orderBy: "profitVolume",
                hide: ["pintu"],
                routes: ["usdt-usdt"],
            }),
        ]);
    });

    test("each pane keeps its own filters, width and alarm", () => {
        const panes = [
            pane({ routes: ["idr-usdt", "usdt-idr", "idr-idr"], size: 62 }),
            pane({
                orderBy: "profitVolume",
                volume: "old",
                minimumProfit: 0,
                hide: ["htx", "pintu"],
                routes: ["usdt-usdt"],
                size: 38,
                muted: true,
            }),
        ];

        expect(parsePanes(paneParams(panes))).toEqual(panes);
    });

    test("defaults stay out of the URL", () => {
        expect(paneParams([pane()]).toString()).toBe("panes=1");
        expect(paneParams([pane(), pane()]).toString()).toBe("panes=2");
    });

    test("no query at all is routes A, B and D beside C", () => {
        const panes = panesOf("");

        expect(panes.map(({ routes }) => routes)).toEqual([
            ["idr-usdt", "usdt-idr", "idr-idr"],
            ["usdt-usdt"],
        ]);
        expect(paneParams(panes).toString()).toBe(
            "panes=2&route=idr-usdt&route=usdt-idr&route=idr-idr&route2=usdt-usdt",
        );
    });

    test("one list with every route survives a reload", () => {
        expect(parsePanes(paneParams([pane()]))).toEqual([pane()]);
    });

    test("bad values fall back instead of failing", () => {
        expect(panesOf("panes=99")).toHaveLength(4);
        expect(panesOf("panes=0")).toHaveLength(1);
        expect(panesOf("panes=two")).toHaveLength(1);
        expect(
            panesOf(
                "panes=2&size=-5&size2=9e9&orderBy2=nope&route2=nope&volume=3&min2=7",
            ),
        ).toEqual([pane(), pane()]);
    });

    test("a lone pane cannot be muted or sized", () => {
        expect(panesOf("mute=1&size=80")).toEqual([pane()]);
    });
});

describe("addPane", () => {
    test("takes the routes no other pane shows", () => {
        const [, added] = addPane([
            pane({ routes: ["idr-usdt", "usdt-idr", "idr-idr"] }),
        ]);

        expect(added?.routes).toEqual(["usdt-usdt"]);
    });

    test("shows every route when none is left over", () => {
        expect(addPane([pane()])[1]?.routes).toEqual([]);
        expect(
            addPane([
                pane({ routes: ["usdt-usdt"] }),
                pane({ routes: ["idr-usdt", "usdt-idr", "idr-idr"] }),
            ])[2]?.routes,
        ).toEqual([]);
    });

    test("copies the other filters but not the mute", () => {
        expect(
            addPane([
                pane({ size: 70 }),
                pane({
                    orderBy: "profitVolume",
                    volume: "old",
                    hide: ["pintu"],
                    size: 30,
                    muted: true,
                }),
            ]),
        ).toEqual([
            pane(),
            pane({
                orderBy: "profitVolume",
                volume: "old",
                hide: ["pintu"],
                muted: true,
            }),
            pane({
                orderBy: "profitVolume",
                volume: "old",
                hide: ["pintu"],
            }),
        ]);
    });

    test("stops at four", () => {
        const four = [pane(), pane(), pane(), pane()];
        expect(addPane(four)).toBe(four);
    });
});

describe("closePane", () => {
    test("drops one pane and evens out the rest", () => {
        expect(
            closePane(
                [pane({ size: 70 }), pane({ routes: ["usdt-usdt"], size: 30 })],
                0,
            ),
        ).toEqual([pane({ routes: ["usdt-usdt"] })]);
    });

    test("never closes the last pane", () => {
        expect(closePane([pane()], 0)).toEqual([pane()]);
    });
});

describe("resizePair", () => {
    test("keeps the sum and leaves both sides usable", () => {
        expect(resizePair([50, 50], 0.62)).toEqual([62, 38]);
        expect(resizePair([50, 50], 0.01)).toEqual([20, 80]);
        expect(resizePair([20, 50], 2)).toEqual([56, 14]);
        expect(resizePair([50, 50], 0.1, 0.35)).toEqual([35, 65]);
        // Too narrow for either side's minimum: split it evenly.
        expect(resizePair([70, 30], 0.9, 0.8)).toEqual([50, 50]);
    });
});
