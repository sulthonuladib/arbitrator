import { describe, expect, test } from "bun:test";

import type { ExchangeLiveBooks } from "@arbitrator/contracts";

import { LiveCoins } from "./live-coins";

const idBySlug = new Map([
    ["gate", 1],
    ["okx", 2],
]);

const MINUTE = 60_000;

/** One exchange whose coin 7 has a book published at `at`. */
const books = (exchangeSlug: string, at: number): ExchangeLiveBooks => ({
    exchangeSlug,
    books: [{ cmcId: 7, at }],
});

describe("LiveCoins", () => {
    test("only coins the sender reports are live", () => {
        const live = new LiveCoins();
        live.update(
            [
                books("gate", 0),
                { exchangeSlug: "okx", books: [] },
                books("unknown", 0),
            ],
            idBySlug,
            0,
        );

        expect(live.has("1:7", 0, 0)).toBe(true);
        expect(live.has("2:7", 0, 0)).toBe(false);
        expect(live.has("1:8", 0, 0)).toBe(false);
    });

    test("a short reconnect is bridged, a longer one is not", () => {
        const live = new LiveCoins();
        live.update([books("gate", 0)], idBySlug, 0);
        live.update([], idBySlug, 4000);
        expect(live.has("1:7", 0, 4000)).toBe(true);

        live.update([], idBySlug, 12_000);
        expect(live.has("1:7", 0, 12_000)).toBe(false);

        live.update([books("gate", 14_000)], idBySlug, 14_000);
        expect(live.has("1:7", 14_000, 14_000)).toBe(true);
    });

    test("nothing stays live when the sender stops answering", () => {
        const live = new LiveCoins();
        live.update([books("gate", 0)], idBySlug, 0);

        expect(live.has("1:7", 0, 10_000)).toBe(true);
        expect(live.has("1:7", 0, 10_001)).toBe(false);
    });

    test("a quiet coin's old book is live while it is the newest one", () => {
        const live = new LiveCoins();
        const now = 60 * MINUTE;
        live.update([books("gate", 0)], idBySlug, now);

        expect(live.has("1:7", 0, now)).toBe(true);
    });

    test("a book from before a long gap is not live", () => {
        const live = new LiveCoins();
        const now = 60 * MINUTE;
        live.update([books("gate", now)], idBySlug, now);

        // The sender has published a new one, but Redis still has the old one.
        expect(live.has("1:7", 0, now)).toBe(false);
        expect(live.has("1:7", now, now)).toBe(true);
    });

    test("no coin is live when published books no longer reach Redis", () => {
        const live = new LiveCoins();
        const stoppedAt = 1000;

        for (let now = stoppedAt; now <= stoppedAt + 12_000; now += 2000) {
            live.update([books("gate", now)], idBySlug, now);
        }

        expect(live.has("1:7", stoppedAt, stoppedAt + 12_000)).toBe(false);
    });
});
