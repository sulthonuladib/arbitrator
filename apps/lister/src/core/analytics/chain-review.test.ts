import { describe, expect, test } from "bun:test";

import {
    toChainReview,
    type ChainReviewSqlRow,
    type ChainReviewUsageSqlRow,
} from "./chain-review";

/** A pending chain as Postgres hands it back through a raw `execute`. */
const row: ChainReviewSqlRow = {
    id: 338,
    code: "ARBI",
    name: "ARBI",
    // `count(...)` comes back as a string (bigint) from Postgres.
    links: "13",
    coins: "13",
    createdAt: "2026-12-15T16:27:37.408Z",
    suggestionId: 13,
    suggestionName: "Arbitrum One",
    suggestionCode: "ARB",
    sharedContracts: "9",
};

const usage: ChainReviewUsageSqlRow[] = [
    {
        chainId: 338,
        exchangeId: 5,
        exchangeName: "Bybit",
        exchangeSlug: "bybit",
        exchangeLogo: "https://example.com/bybit.png",
        links: "13",
        // `string_agg` of each link's label, some already joined.
        labels: "ARBI,ARBI, ARBITRUM",
    },
    {
        chainId: 999,
        exchangeId: 1,
        exchangeName: "Indodax",
        exchangeSlug: "indodax",
        exchangeLogo: "https://example.com/indodax.png",
        links: "1",
        labels: null,
    },
];

describe("toChainReview", () => {
    test("coerces counts and dates", () => {
        const review = toChainReview(row, usage);

        expect(review.links).toBe(13);
        expect(review.coins).toBe(13);
        expect(review.createdAt).toEqual(new Date("2026-12-15T16:27:37.408Z"));
    });

    test("keeps only this chain's exchanges, with each label once", () => {
        expect(toChainReview(row, usage).exchanges).toEqual([
            {
                id: 5,
                name: "Bybit",
                slug: "bybit",
                logo: "https://example.com/bybit.png",
                labels: ["ARBI", "ARBITRUM"],
                links: 13,
            },
        ]);
    });

    test("nests the suggestion, or leaves it null", () => {
        expect(toChainReview(row, usage).suggestion).toEqual({
            chain: { id: 13, name: "Arbitrum One", code: "ARB" },
            sharedContracts: 9,
        });

        expect(
            toChainReview(
                {
                    ...row,
                    suggestionId: null,
                    suggestionName: null,
                    suggestionCode: null,
                    sharedContracts: null,
                },
                usage,
            ).suggestion,
        ).toBeNull();
    });

    test("an unused chain has no exchanges", () => {
        expect(toChainReview({ ...row, id: 1 }, usage).exchanges).toEqual([]);
    });
});
