import type {
    BookLevel,
    VolumeSignal,
    VolumeTrade,
} from "@arbitrator/contracts";

export type WalkInput = {
    /** Where the coins are bought, cheapest first. */
    asks: readonly BookLevel[];
    /** Where they are sold, highest first. */
    bids: readonly BookLevel[];
    /** Rupiah per unit of each book's own currency; 1 for a Rupiah book. */
    buyRate: number;
    sellRate: number;
    /** The least a part of the trade must earn, e.g. 0.001 for 0.1%. */
    minMargin: number;
    /** The smallest trade worth making, in Rupiah. */
    minSize: number;
    /** Sizes in Rupiah to work the trade out for, smallest first. */
    sizes: readonly number[];
};

export type Walk = Pick<
    VolumeSignal,
    | "bestSize"
    | "bestProfit"
    | "buyPrice"
    | "sellPrice"
    | "limitedBy"
    | "trades"
>;

type Totals = { cost: number; revenue: number; coins: number };

/**
 * Trade two books against each other, one matching slice at a time: the
 * cheapest coins on sale go to the highest bidder. Each slice earns no more
 * than the one before it, so the best size is where a slice first earns less
 * than `minMargin`. When that comes before `minSize`, the trade is taken up to
 * `minSize` and no further. `undefined` when the best trade of at least that
 * size does not earn `minMargin` as a whole, or the books are not that deep.
 */
export function walkBooks(input: WalkInput): Walk | undefined {
    const { asks, bids, buyRate, sellRate, minMargin, minSize, sizes } = input;
    const total: Totals = { cost: 0, revenue: 0, coins: 0 };
    const trades: Array<VolumeTrade | null> = [];
    let best: Totals | undefined;
    let askIndex = 0;
    let bidIndex = 0;
    let askLeft = asks[0]?.[1] ?? 0;
    let bidLeft = bids[0]?.[1] ?? 0;

    while (best === undefined || trades.length < sizes.length) {
        const ask = asks[askIndex];
        const bid = bids[bidIndex];

        if (!ask || !bid) break;
        const buy = ask[0] * buyRate;
        const sell = bid[0] * sellRate;

        const coins = Math.min(askLeft, bidLeft);
        const cost = coins * buy;

        if (best === undefined && sell / buy - 1 < minMargin) {
            if (total.coins === 0) return undefined;
            const missing = Math.max(0, minSize - total.cost);

            if (missing <= cost) {
                const part = missing / buy;
                best = {
                    cost: Math.max(total.cost, minSize),
                    revenue: total.revenue + part * sell,
                    coins: total.coins + part,
                };
            }
        }

        // Sizes that end inside this slice take only a part of it.
        for (const size of sizes.slice(trades.length)) {
            if (total.cost + cost < size) break;
            const part = (size - total.cost) / buy;
            const bought = total.coins + part;
            const earned = total.revenue + part * sell;
            trades.push({
                profit: earned - size,
                buyPrice: size / bought,
                sellPrice: earned / bought,
            });
        }

        total.cost += cost;
        total.revenue += coins * sell;
        total.coins += coins;
        askLeft -= coins;
        bidLeft -= coins;

        if (askLeft <= 0) {
            askIndex += 1;
            askLeft = asks[askIndex]?.[1] ?? 0;
        }

        if (bidLeft <= 0) {
            bidIndex += 1;
            bidLeft = bids[bidIndex]?.[1] ?? 0;
        }
    }

    const { cost, revenue, coins } = best ?? total;

    if (coins === 0 || cost < minSize || revenue / cost - 1 < minMargin) {
        return undefined;
    }

    while (trades.length < sizes.length) trades.push(null);

    return {
        bestSize: cost,
        bestProfit: revenue - cost,
        buyPrice: cost / coins,
        sellPrice: revenue / coins,
        limitedBy: best ? "price" : "depth",
        trades,
    };
}
