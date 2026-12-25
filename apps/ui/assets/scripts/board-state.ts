/** Fired on `document` once the board's hide/sort state is on the DOM. */
export const BOARD_APPLIED_EVENT = "signal-board:applied";

/** The visually first card, i.e. the highest-ranked one after filtering. */
export type BoardTop = {
    /** The card's DOM id (`signal-card-<cmc>-<buy>-<sell>`). */
    id: string;
    /** The API's profit ratio: `(sell - buy) / buy`, so 0.0125 is 1.25%. */
    profitPercentage: number;
};

export type BoardAppliedDetail = {
    top: BoardTop | null;
};
