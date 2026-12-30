import type {
    BookLevel,
    NormalizedOrderbookEvent,
    StoredBook,
} from "@arbitrator/contracts";

/** Digits kept of a computed number; more is only rounding noise. */
const PRECISION = 12;

const tidy = (value: number): number => Number(value.toPrecision(PRECISION));

export type StoredBookOptions = {
    /** Rupiah books carry the level's worth in Rupiah instead of its coins. */
    idrQuoted: boolean;
    /** Coins per quoted unit, e.g. 1000 for `1000SATS`. */
    multiplier: number;
    /** When the book was published, in Unix ms. */
    at: number;
};

function toLevels(
    levels: NormalizedOrderbookEvent["asks"],
    { idrQuoted, multiplier }: StoredBookOptions,
): BookLevel[] {
    const result: BookLevel[] = [];

    for (const [quoted, amount] of levels) {
        const price = multiplier === 1 ? quoted : tidy(quoted / multiplier);

        const coins = idrQuoted
            ? tidy(amount / price)
            : multiplier === 1
              ? amount
              : tidy(amount * multiplier);

        // A level without a price or an amount cannot be traded.
        if (!(price > 0 && coins > 0)) continue;

        if (!Number.isFinite(price) || !Number.isFinite(coins)) continue;
        result.push([price, coins]);
    }

    return result;
}

/** Bring a published book into the one form every stored book has. */
export function toStoredBook(
    orderbook: NormalizedOrderbookEvent,
    options: StoredBookOptions,
): StoredBook {
    return {
        at: options.at,
        asks: toLevels(orderbook.asks, options),
        bids: toLevels(orderbook.bids, options),
    };
}
