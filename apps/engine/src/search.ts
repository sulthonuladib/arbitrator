import {
    type BestPrices,
    type OpportunityLeg,
    quoteField,
    SIGNAL_SIZES,
    type StoredBook,
    type VolumeSignal,
} from "@arbitrator/contracts";

import type { LiveCoins } from "./live-coins";
import type { OpenGaps } from "./open-gaps";
import { walkBooks } from "./walk";

/** The least every part of a trade must earn, before fees: 0.1%. */
export const MIN_MARGIN = 0.001;

/** Digits kept of a price; more is only rounding noise. */
const PRICE_PRECISION = 10;

export type SearchInput = {
    legs: readonly OpportunityLeg[];
    /** By `quoteField`, as are the books and the live coins. */
    prices: ReadonlyMap<string, BestPrices>;
    /** Rupiah per unit of an exchange's currency; absent when unknown. */
    rateOf: (exchangeId: number) => number | undefined;
    live: LiveCoins;
    gaps: OpenGaps;
    /** The smallest trade to look for, in Rupiah. */
    minSize: number;
    /** Load full books; one that is missing is left out. */
    loadBooks: (fields: string[]) => Promise<Map<string, StoredBook>>;
    now: number;
};

export type SearchResult = {
    signals: VolumeSignal[];
    /** Routes whose best prices left a gap, so whose books were loaded. */
    candidates: number;
};

type Candidate = {
    leg: OpportunityLeg;
    buyField: string;
    sellField: string;
    buyRate: number;
    sellRate: number;
};

const legKey = (leg: OpportunityLeg): string =>
    `${leg.cmcId}:${leg.buyExchangeId}:${leg.sellExchangeId}`;

/** Routes whose best prices leave a gap, of coins whose books are up to date. */
export function findCandidates(
    input: Pick<SearchInput, "legs" | "prices" | "rateOf" | "live" | "now">,
): Candidate[] {
    const { legs, prices, rateOf, live, now } = input;
    const candidates: Candidate[] = [];

    for (const leg of legs) {
        const buyRate = rateOf(leg.buyExchangeId);
        const sellRate = rateOf(leg.sellExchangeId);

        if (buyRate === undefined || sellRate === undefined) continue;
        const buyField = quoteField(leg.buyExchangeId, leg.cmcId);
        const sellField = quoteField(leg.sellExchangeId, leg.cmcId);
        const buyPrices = prices.get(buyField);
        const sellPrices = prices.get(sellField);

        if (!buyPrices || !sellPrices) continue;
        const buy = buyPrices.ask * buyRate;
        const sell = sellPrices.bid * sellRate;

        // `0` is an empty side: nobody is selling, or nobody is buying.
        if (!(buy > 0 && sell / buy - 1 >= MIN_MARGIN)) continue;

        if (!live.has(buyField, buyPrices.at, now)) continue;

        if (!live.has(sellField, sellPrices.at, now)) continue;
        candidates.push({ leg, buyField, sellField, buyRate, sellRate });
    }

    return candidates;
}

const tidy = (price: number): number =>
    Number(price.toPrecision(PRICE_PRECISION));

/** One pass over every route: which trades earn something, and at what size. */
export async function search(input: SearchInput): Promise<SearchResult> {
    const { gaps, minSize, now } = input;
    const candidates = findCandidates(input);

    const fields = new Set(
        candidates.flatMap(({ buyField, sellField }) => [buyField, sellField]),
    );

    const books = await input.loadBooks([...fields]);
    const signals: VolumeSignal[] = [];

    for (const candidate of candidates) {
        const { leg, buyField, sellField, buyRate, sellRate } = candidate;
        const buyBook = books.get(buyField);
        const sellBook = books.get(sellField);

        if (!buyBook || !sellBook) continue;

        // The books may be newer than the prices that picked them.
        const walk = walkBooks({
            asks: buyBook.asks,
            bids: sellBook.bids,
            buyRate,
            sellRate,
            minMargin: MIN_MARGIN,
            minSize,
            sizes: SIGNAL_SIZES,
        });

        if (!walk) continue;

        signals.push({
            ...leg,
            bestSize: Math.round(walk.bestSize),
            bestProfit: Math.round(walk.bestProfit),
            buyPrice: tidy(walk.buyPrice),
            sellPrice: tidy(walk.sellPrice),
            limitedBy: walk.limitedBy,
            trades: walk.trades.map(
                (trade) =>
                    trade && {
                        profit: Math.round(trade.profit),
                        buyPrice: tidy(trade.buyPrice),
                        sellPrice: tidy(trade.sellPrice),
                    },
            ),
            openedAt: gaps.seen(legKey(leg), now),
            bookAt: Math.min(buyBook.at, sellBook.at),
        });
    }

    gaps.sweep(now);
    signals.sort((a, b) => b.bestProfit - a.bestProfit);

    return { signals, candidates: candidates.length };
}

/** After a restart: carry on counting for the gaps that were open before it. */
export function restoreGaps(
    gaps: OpenGaps,
    signals: readonly VolumeSignal[],
    now: number,
): void {
    for (const signal of signals) {
        gaps.seen(legKey(signal), now, signal.openedAt);
    }
}
