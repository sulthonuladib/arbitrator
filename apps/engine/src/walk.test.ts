import { describe, expect, test } from "bun:test";

import type { BookLevel } from "@arbitrator/contracts";

import { walkBooks, type WalkInput } from "./walk";

const walk = (input: Partial<WalkInput>) =>
    walkBooks({
        asks: [],
        bids: [],
        buyRate: 1,
        sellRate: 1,
        minMargin: 0.001,
        minSize: 0,
        sizes: [],
        ...input,
    });

describe("walkBooks", () => {
    test("stops where the next part no longer earns enough", () => {
        const result = walk({
            asks: [
                [100, 10],
                [104, 10],
                [109.95, 50],
            ],
            bids: [
                [110, 15],
                [105, 100],
            ],
        });

        // 10 at 100 -> 110, 5 at 104 -> 110, 5 at 104 -> 105, then 109.95 > 105.
        expect(result?.bestSize).toBeCloseTo(1000 + 520 + 520, 6);
        expect(result?.bestProfit).toBeCloseTo(100 + 30 + 5, 6);
        expect(result?.buyPrice).toBeCloseTo(2040 / 20, 6);
        expect(result?.sellPrice).toBeCloseTo(2175 / 20, 6);
        expect(result?.limitedBy).toBe("price");
    });

    test("a part that earns less than the minimum is left out", () => {
        const result = walk({
            asks: [
                [100, 1],
                [100.95, 1],
            ],
            bids: [[101, 10]],
        });

        // The second coin would earn 0.05%, under the 0.1% asked for.
        expect(result?.bestSize).toBe(100);
        expect(result?.bestProfit).toBeCloseTo(1, 9);
    });

    test("says so when a book runs out of levels first", () => {
        const result = walk({ asks: [[100, 2]], bids: [[110, 50]] });

        expect(result?.bestSize).toBe(200);
        expect(result?.limitedBy).toBe("depth");
    });

    test("goes on to the smallest size asked for, but no further", () => {
        const books: Partial<WalkInput> = {
            asks: [[100, 100]],
            bids: [
                [110, 10],
                [90, 1000],
            ],
        };

        // Best at 1000, so a smaller minimum changes nothing.
        expect(walk({ ...books, minSize: 800 })?.bestSize).toBe(1000);

        // 10 coins sell at 110, and the 5 that are still needed at 90.
        const result = walk({ ...books, minSize: 1500 });
        expect(result?.bestSize).toBe(1500);
        expect(result?.bestProfit).toBeCloseTo(50, 6);
        expect(result?.sellPrice).toBeCloseTo(1550 / 15, 6);
        expect(result?.limitedBy).toBe("price");

        // By 2000 the loss on the rest has eaten the profit.
        expect(walk({ ...books, minSize: 2000 })).toBeUndefined();
        // Only 10,000 worth is for sale.
        expect(walk({ ...books, minSize: 20_000 })).toBeUndefined();
        expect(
            walk({ asks: [[100, 2]], bids: [[110, 50]], minSize: 300 }),
        ).toBeUndefined();
    });

    test("nothing to earn is undefined", () => {
        expect(walk({ asks: [[100, 1]], bids: [[100, 1]] })).toBeUndefined();
        expect(walk({ asks: [[100, 1]], bids: [[100.05, 1]] })).toBeUndefined();
        expect(walk({ asks: [], bids: [[1, 1]] })).toBeUndefined();
        expect(walk({ asks: [[1, 1]], bids: [] })).toBeUndefined();
    });

    test("profit at each size uses the average price, past the best size too", () => {
        const result = walk({
            asks: [[100, 100]],
            bids: [
                [110, 10],
                [90, 1000],
            ],
            sizes: [500, 1000, 2000, 20_000],
        });

        expect(result?.bestSize).toBeCloseTo(1000, 6);
        // 2000 buys 20 coins: 10 sell at 110 and 10 at 90, so nothing is left.
        expect(result?.trades[0]?.profit).toBeCloseTo(50, 6);
        expect(result?.trades[1]?.profit).toBeCloseTo(100, 6);
        expect(result?.trades[2]?.profit).toBeCloseTo(0, 6);
        // Only 10,000 worth is for sale.
        expect(result?.trades[3]).toBeNull();
        expect(result?.trades[2]?.buyPrice).toBeCloseTo(100, 6);
        expect(result?.trades[2]?.sellPrice).toBeCloseTo(100, 6);
    });

    test("one rate turns a USDT book into Rupiah", () => {
        const result = walk({
            asks: [[1, 100]],
            bids: [[18_700, 40]],
            buyRate: 18_500,
        });

        expect(result?.bestSize).toBe(40 * 18_500);
        expect(result?.bestProfit).toBe(40 * 200);
        expect(result?.buyPrice).toBe(18_500);
    });

    test("agrees with trading one small piece at a time", () => {
        let seed = 7;

        const random = (): number => {
            seed = (seed * 16_807) % 2_147_483_647;

            return seed / 2_147_483_647;
        };

        const side = (start: number, step: number): BookLevel[] => {
            let price = start;

            return Array.from({ length: 1 + Math.floor(random() * 12) }, () => {
                price += step * random();

                return [price, 1 + Math.floor(random() * 9)];
            });
        };

        for (let round = 0; round < 2000; round += 1) {
            const asks = side(100, 1);
            const bids = side(104, -1);
            const sizes = [300, 900, 2500];
            const minSize = [0, 700, 2000][round % 3] ?? 0;
            const result = walk({ asks, bids, sizes, minSize });

            // Whole coins only, so a coin is the smallest piece.
            const buys = asks.flatMap(([p, n]) => Array(n).fill(p));
            const sells = bids.flatMap(([p, n]) => Array(n).fill(p));
            const pairs = Math.min(buys.length, sells.length);
            let size = 0;
            let profit = 0;
            let bought = 0;

            for (; bought < pairs; bought += 1) {
                const i = bought;

                if (sells[i] / buys[i] - 1 < 0.001) break;
                size += buys[i];
                profit += sells[i] - buys[i];
            }

            for (let i = bought; i < pairs && size < minSize; i += 1) {
                const part = Math.min(1, (minSize - size) / buys[i]);
                size += part * buys[i];
                profit += part * (sells[i] - buys[i]);
            }

            if (size < minSize - 1e-6 || profit / size < 0.001) {
                size = 0;
                profit = 0;
            }

            expect(result?.bestSize ?? 0).toBeCloseTo(size, 6);
            expect(result?.bestProfit ?? 0).toBeCloseTo(profit, 6);

            if (!result) continue;

            for (const [index, target] of sizes.entries()) {
                let left = target;
                let earned = -target;

                for (let i = 0; i < pairs && left > 0; i += 1) {
                    const part = Math.min(1, left / buys[i]);
                    left -= part * buys[i];
                    earned += part * sells[i];
                }

                const got = result.trades[index];

                if (left > 1e-6) expect(got).toBeNull();
                else expect(got?.profit).toBeCloseTo(earned, 6);
            }
        }
    });
});
