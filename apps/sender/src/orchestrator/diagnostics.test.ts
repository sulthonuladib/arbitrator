import { describe, expect, test } from "bun:test";

import { Diagnostics } from "./diagnostics";

const desired = (
    entries: Array<[string, Array<[number, string]>]>,
): Map<string, Map<number, string>> =>
    new Map(entries.map(([slug, symbols]) => [slug, new Map(symbols)]));

describe("Diagnostics", () => {
    test("records a per-coin failure with the desired symbol and counts repeats", () => {
        const diagnostics = new Diagnostics();
        diagnostics.setDesired(desired([["binance", [[1, "BTC"]]]]));

        diagnostics.error("binance", "binance rejected BTCUSDT: unknown", [1]);
        diagnostics.error("binance", "binance rejected BTCUSDT: unknown", [1]);

        const snapshot = diagnostics.snapshot();

        expect(snapshot.failures).toHaveLength(1);
        expect(snapshot.failures[0]).toMatchObject({
            exchangeSlug: "binance",
            cmcId: 1,
            symbol: "BTC",
            message: "binance rejected BTCUSDT: unknown",
            count: 2,
        });
        expect(snapshot.exchangeErrors).toEqual([]);
    });

    test("records an unattributed error per exchange", () => {
        const diagnostics = new Diagnostics();
        diagnostics.setDesired(desired([["binance", [[1, "BTC"]]]]));

        diagnostics.error("binance", "socket closed");

        expect(diagnostics.snapshot().exchangeErrors).toEqual([
            expect.objectContaining({
                exchangeSlug: "binance",
                message: "socket closed",
                count: 1,
            }),
        ]);
    });

    test("a successful subscribe clears the coin's failure", () => {
        const diagnostics = new Diagnostics();
        diagnostics.setDesired(desired([["binance", [[1, "BTC"]]]]));

        diagnostics.error("binance", "rejected", [1]);
        diagnostics.subscribed("binance", [1]);

        expect(diagnostics.snapshot().failures).toEqual([]);
    });

    test("a reconnect clears exchange-wide errors", () => {
        const diagnostics = new Diagnostics();
        diagnostics.setDesired(desired([["binance", [[1, "BTC"]]]]));

        diagnostics.error("binance", "socket closed");
        diagnostics.connected("binance");

        expect(diagnostics.snapshot().exchangeErrors).toEqual([]);
    });

    test("reconcile prunes failures for coins no longer desired", () => {
        const diagnostics = new Diagnostics();
        diagnostics.setDesired(
            desired([
                [
                    "binance",
                    [
                        [1, "BTC"],
                        [2, "ETH"],
                    ],
                ],
                ["gate", [[1, "BTC"]]],
            ]),
        );

        diagnostics.error("binance", "rejected", [1, 2]);
        diagnostics.error("gate", "rejected", [1]);

        // ETH unassigned and gate stopped: both entries disappear.
        diagnostics.setDesired(desired([["binance", [[1, "BTC"]]]]));

        const snapshot = diagnostics.snapshot();

        expect(
            snapshot.failures.map(
                (item) => `${item.exchangeSlug}:${item.cmcId}`,
            ),
        ).toEqual(["binance:1"]);
        expect(snapshot.exchangeErrors).toEqual([]);
    });

    test("stopping every exchange clears all diagnostics", () => {
        const diagnostics = new Diagnostics();
        diagnostics.setDesired(desired([["binance", [[1, "BTC"]]]]));

        diagnostics.error("binance", "rejected", [1]);
        diagnostics.error("binance", "socket closed");
        diagnostics.setDesired(new Map());

        expect(diagnostics.snapshot()).toEqual({
            failures: [],
            exchangeErrors: [],
        });
    });
});
