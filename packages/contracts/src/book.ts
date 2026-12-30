import { type Static, Type as t } from "typebox";
import { Compile } from "typebox/compile";

import { orderbookLevelSchema } from "./orderbook";

/**
 * Redis hash with the newest full book of every coin on every exchange. The
 * field is `quoteField(exchangeId, cmcId)`, the value `encodeBook`.
 */
export const OrderbooksKey = "orderbooks" as const;

/**
 * Redis hash with only the best prices of the same books, under the same
 * fields: small enough to read whole, to find which books are worth loading.
 */
export const BestPricesKey = "orderbook-best-prices" as const;

/** `[price, coins]`: price of one coin in the exchange's own currency. */
export type BookLevel = Static<typeof orderbookLevelSchema>;

/**
 * A book in one form for every exchange: single-coin prices (not per 1000) in
 * the exchange's own currency (Rupiah or USDT), and amounts in coins. Both
 * sides are best price first; an empty side means nobody is offering.
 */
export type StoredBook = {
    /** When the sender published it, in Unix ms. */
    at: number;
    asks: BookLevel[];
    bids: BookLevel[];
};

/** The best ask and bid of a book; `0` when that side is empty. */
export type BestPrices = { at: number; ask: number; bid: number };

const encodedBookSchema = t.Tuple([
    t.Number(),
    t.Array(orderbookLevelSchema),
    t.Array(orderbookLevelSchema),
]);

/** Compiled: `Value.Check` is 40 times slower, and the engine reads ~1,000/s. */
const encodedBook = Compile(encodedBookSchema);

export function encodeBook(book: StoredBook): string {
    return JSON.stringify([book.at, book.asks, book.bids]);
}

/** Read a stored book; `undefined` when it is missing or malformed. */
export function decodeBook(value: string | null): StoredBook | undefined {
    if (value === null) return undefined;

    let parsed: unknown;

    try {
        parsed = JSON.parse(value);
    } catch {
        return undefined;
    }

    if (!encodedBook.Check(parsed)) return undefined;
    const [at, asks, bids] = parsed;

    return { at, asks, bids };
}

export function bestPrices(book: StoredBook): BestPrices {
    return {
        at: book.at,
        ask: book.asks[0]?.[0] ?? 0,
        bid: book.bids[0]?.[0] ?? 0,
    };
}

export function encodeBestPrices(best: BestPrices): string {
    return `${best.ask},${best.bid},${best.at}`;
}

/** Read stored best prices; `undefined` when missing or malformed. */
export function decodeBestPrices(value: string | null): BestPrices | undefined {
    const parts = value?.split(",") ?? [];

    if (parts.length !== 3 || parts.some((part) => part.trim() === "")) {
        return undefined;
    }

    const [ask, bid, at] = parts.map(Number);

    if (![ask, bid, at].every(Number.isFinite)) return undefined;

    return { ask: ask!, bid: bid!, at: at! };
}
