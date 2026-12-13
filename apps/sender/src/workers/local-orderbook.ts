/**
 * Local L2 orderbook for exchanges that stream a snapshot followed by
 * incremental updates (OKX `books`, Bitget `books`, Bybit `orderbook.N`).
 *
 * Pure: no I/O, no time. Levels are keyed by numeric price so `"0.10"` and
 * `"0.1"` merge; the exchange's original strings are kept for debugging.
 */

/** A level as exchanges send it: `[price, size, ...extra]`. */
export type RawLevel = ReadonlyArray<string | number>;

export type BookLevel = {
    price: number;
    size: number;
    /** Price exactly as the exchange sent it. */
    rawPrice: string;
    /** Size exactly as the exchange sent it. */
    rawSize: string;
};

export type BookTop = {
    /** Best first: highest price. */
    bids: BookLevel[];
    /** Best first: lowest price. */
    asks: BookLevel[];
};

const descending = (a: number, b: number) => b - a;
const ascending = (a: number, b: number) => a - b;

function applySide(side: Map<number, BookLevel>, rows: readonly RawLevel[]) {
    for (const row of rows) {
        if (row[0] === undefined || row[1] === undefined) continue;
        const rawPrice = String(row[0]);
        const rawSize = String(row[1]);
        const price = Number(rawPrice);
        const size = Number(rawSize);

        if (!Number.isFinite(price) || !Number.isFinite(size)) continue;

        // Size 0 removes the level on every supported exchange.
        if (size <= 0) side.delete(price);
        else side.set(price, { price, size, rawPrice, rawSize });
    }
}

function sortedLevels(
    side: Map<number, BookLevel>,
    compare: (a: number, b: number) => number,
    depth: number,
): BookLevel[] {
    const prices = [...side.keys()].sort(compare);
    const levels: BookLevel[] = [];

    for (const price of prices) {
        if (levels.length >= depth) break;
        const level = side.get(price);

        if (level) levels.push(level);
    }

    return levels;
}

/**
 * Drop levels beyond the depth the exchange maintains. A level that falls out
 * of the exchange's window is not always deleted explicitly, so keeping it
 * could resurface a stale price once the book moves back.
 */
function trimSide(
    side: Map<number, BookLevel>,
    compare: (a: number, b: number) => number,
    maxDepth: number,
) {
    if (side.size <= maxDepth) return;
    const prices = [...side.keys()].sort(compare);

    for (const price of prices.slice(maxDepth)) side.delete(price);
}

export class LocalOrderbook {
    private readonly bids = new Map<number, BookLevel>();
    private readonly asks = new Map<number, BookLevel>();

    constructor(
        /** Levels per side the exchange maintains for the channel. */
        private readonly maxDepth: number = Number.POSITIVE_INFINITY,
    ) {}

    get isEmpty(): boolean {
        return this.bids.size === 0 && this.asks.size === 0;
    }

    clear(): void {
        this.bids.clear();
        this.asks.clear();
    }

    /** Replace the whole book with a snapshot. */
    replace(bids: readonly RawLevel[], asks: readonly RawLevel[]): void {
        this.clear();
        this.apply(bids, asks);
    }

    /** Merge an incremental update (size 0 = delete, otherwise upsert). */
    apply(bids: readonly RawLevel[], asks: readonly RawLevel[]): void {
        applySide(this.bids, bids);
        applySide(this.asks, asks);
        trimSide(this.bids, descending, this.maxDepth);
        trimSide(this.asks, ascending, this.maxDepth);
    }

    /** The best `depth` levels on each side, best first. */
    top(depth: number): BookTop {
        return {
            bids: sortedLevels(this.bids, descending, depth),
            asks: sortedLevels(this.asks, ascending, depth),
        };
    }
}

/** A best bid at or above the best ask means the local book is corrupt. */
export function isCrossed(top: BookTop): boolean {
    const bestBid = top.bids[0];
    const bestAsk = top.asks[0];

    if (!bestBid || !bestAsk) return false;

    return bestBid.price >= bestAsk.price;
}
