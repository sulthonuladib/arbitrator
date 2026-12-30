import { describe, expect, test } from "bun:test";

import { WorkerPool } from "./pool";
import { type ListerGateway, Orchestrator } from "./service";
import type { StartedStore } from "./started-store";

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

function fakeStore(saved: string[] = []) {
    const saves: string[][] = [];

    const store: StartedStore = {
        async load() {
            return saved;
        },
        async save(slugs) {
            saves.push(slugs);
        },
    };

    return { store, saves };
}

describe("Orchestrator restart", () => {
    test("every start and stop saves the whole list", () => {
        const { store, saves } = fakeStore();
        const { lister } = fakeLister();

        const orchestrator = new Orchestrator(
            new WorkerPool(),
            lister,
            0,
            store,
        );

        orchestrator.startBatch(["binance", "gate"]);
        orchestrator.startBatch(["gate"]);
        orchestrator.stop("binance");

        expect(saves).toEqual([["binance", "gate"], ["gate"]]);
    });

    test("resume starts what was saved, without saving it again", async () => {
        const { store, saves } = fakeStore(["binance", "gate", "removed-one"]);
        const { lister, calls } = fakeLister();

        const orchestrator = new Orchestrator(
            new WorkerPool(),
            lister,
            0,
            store,
        );

        await orchestrator.resume();

        expect(orchestrator.status().started).toEqual(["binance", "gate"]);
        // Never an empty sync first: that would clear every opportunity.
        expect(calls.sync).toEqual([[1, 2]]);
        expect(saves).toEqual([]);
    });

    test("resume keeps trying until lister answers", async () => {
        const { store } = fakeStore(["binance", "gate"]);
        const { lister, calls } = fakeLister();
        let failures = 2;

        const orchestrator = new Orchestrator(
            new WorkerPool(),
            {
                ...lister,
                async resolveExchangeIds(slugs) {
                    if (failures > 0) {
                        failures -= 1;
                        throw new Error("lister is not up yet");
                    }

                    return await lister.resolveExchangeIds(slugs);
                },
            },
            0,
            store,
            1,
        );

        await orchestrator.resume();

        expect(failures).toBe(0);
        expect(calls.sync).toEqual([[1, 2]]);
    });

    test("a stop made before the list has loaded is not undone", async () => {
        const { lister } = fakeLister();
        const loading = Promise.withResolvers<string[]>();

        const orchestrator = new Orchestrator(new WorkerPool(), lister, 0, {
            load: () => loading.promise,
            async save() {},
        });

        const resumed = orchestrator.resume();
        orchestrator.start("gate");
        orchestrator.stop("gate");
        loading.resolve(["binance", "gate"]);
        await resumed;

        expect(orchestrator.status().started).toEqual(["binance"]);
    });

    test("a start before the list has loaded is added to it", async () => {
        const { lister, calls } = fakeLister();
        const loading = Promise.withResolvers<string[]>();
        const saves: string[][] = [];

        const orchestrator = new Orchestrator(new WorkerPool(), lister, 0, {
            load: () => loading.promise,
            async save(slugs) {
                saves.push(slugs);
            },
        });

        const resumed = orchestrator.resume();
        orchestrator.start("lbank");
        // Not running yet, but the operator wants it to stay off.
        orchestrator.stop("okx");
        expect(orchestrator.status().started).toEqual(["lbank"]);
        await Bun.sleep(5);

        // Neither saved nor acted on: both would lose the saved exchanges.
        await orchestrator.runReconcile();
        expect(saves).toEqual([]);
        expect(calls.sync).toEqual([]);

        loading.resolve(["binance", "gate", "okx"]);
        await resumed;

        expect(orchestrator.status().started).toEqual([
            "lbank",
            "binance",
            "gate",
        ]);
        expect(saves).toEqual([["lbank", "binance", "gate"]]);
        expect(calls.sync).toHaveLength(1);

        // From here on every change is saved at once again.
        orchestrator.stop("gate");
        expect(saves.at(-1)).toEqual(["lbank", "binance"]);
    });
});
