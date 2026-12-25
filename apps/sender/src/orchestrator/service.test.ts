import { describe, expect, test } from "bun:test";

import { WorkerPool } from "./pool";
import { type ListerGateway, Orchestrator } from "./service";

function fakeLister() {
    const calls = {
        resolve: 0,
        transferable: 0,
        sync: new Array<number[]>(),
    };

    const lister: ListerGateway = {
        async resolveExchangeIds() {
            calls.resolve += 1;

            return new Map([
                ["binance", 1],
                ["gate", 2],
            ]);
        },
        async listTransferableCoins() {
            calls.transferable += 1;

            return {
                exchanges: [
                    { id: 1, slug: "binance", baseCurrency: "usdt" },
                    { id: 2, slug: "gate", baseCurrency: "usdt" },
                ],
                subscriptions: [],
                routes: [],
            };
        },
        async syncOpportunities(exchangeIds) {
            calls.sync.push([...exchangeIds]);
        },
    };

    return { lister, calls };
}

describe("Orchestrator batch mutations", () => {
    test("startBatch adds every supported slug before one reconcile", async () => {
        const { lister, calls } = fakeLister();
        const orchestrator = new Orchestrator(new WorkerPool(), lister, 0);

        const result = orchestrator.startBatch([
            "binance",
            "gate",
            "not-an-exchange",
            "binance",
        ]);

        expect(result).toEqual({
            started: ["binance", "gate"],
            skipped: [
                {
                    slug: "not-an-exchange",
                    reason: "exchange worker not implemented",
                },
            ],
        });
        expect(orchestrator.status().started).toEqual(["binance", "gate"]);

        await Bun.sleep(10);

        expect(calls.resolve).toBe(1);
        expect(calls.transferable).toBe(1);
        expect(calls.sync).toEqual([[1, 2]]);
    });

    test("stopBatch removes a selection with one reconcile", async () => {
        const { lister, calls } = fakeLister();
        const orchestrator = new Orchestrator(new WorkerPool(), lister, 0);

        orchestrator.startBatch(["binance", "gate"]);
        await Bun.sleep(10);

        const result = orchestrator.stopBatch(["binance", "gate", "binance"]);

        expect(result).toEqual({ stopped: ["binance", "gate"] });
        expect(orchestrator.status().started).toEqual([]);

        await Bun.sleep(10);

        expect(calls.resolve).toBe(1);
        expect(calls.transferable).toBe(1);
        expect(calls.sync).toEqual([[1, 2], []]);
    });
});
