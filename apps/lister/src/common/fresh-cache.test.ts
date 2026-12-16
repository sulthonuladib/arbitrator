import { describe, expect, test } from "bun:test";

import { FreshCache } from "./fresh-cache";

function deferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (error: Error) => void;

    const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
    });

    return { promise, resolve, reject };
}

describe("FreshCache", () => {
    test("reuses a value until its TTL expires", async () => {
        let now = 0;
        let loads = 0;

        const cache = new FreshCache(
            100,
            async () => ++loads,
            () => now,
        );

        expect(await cache.get()).toBe(1);
        now = 99;
        expect(await cache.get()).toBe(1);

        now = 100;
        expect(await cache.get()).toBe(2);
        expect(loads).toBe(2);
    });

    test("shares one in-flight load between concurrent callers", async () => {
        let loads = 0;
        const pending = deferred<number>();

        const cache = new FreshCache(100, () => {
            loads += 1;

            return pending.promise;
        });

        const first = cache.get();
        const second = cache.get();
        pending.resolve(7);

        expect(await first).toBe(7);
        expect(await second).toBe(7);
        expect(loads).toBe(1);
    });

    test("invalidating during a load discards the stale result", async () => {
        const pending = deferred<number>();
        let calls = 0;

        const cache = new FreshCache(100, () => {
            calls += 1;

            return calls === 1 ? pending.promise : Promise.resolve(2);
        });

        const stale = cache.get();
        cache.invalidate();
        pending.resolve(1);

        // The caller awaiting the pre-invalidation load must not receive the
        // stale value; it reloads into the new generation.
        expect(await stale).toBe(2);
        expect(calls).toBe(2);
    });

    test("an old load cannot repopulate the cache after invalidation", async () => {
        let now = 0;
        let generation = 1;
        const first = deferred<number>();
        const second = deferred<number>();

        const cache = new FreshCache(
            100,
            () => (generation === 1 ? first.promise : second.promise),
            () => now,
        );

        const stale = cache.get();
        cache.invalidate();
        generation = 2;
        const fresh = cache.get();

        first.resolve(1);
        // The stale caller re-enters get() and joins the new load.
        const staleResult = stale.then((value) => value);
        second.resolve(2);

        expect(await fresh).toBe(2);
        expect(await staleResult).toBe(2);

        now = 50;
        expect(await cache.get()).toBe(2);
    });
});
