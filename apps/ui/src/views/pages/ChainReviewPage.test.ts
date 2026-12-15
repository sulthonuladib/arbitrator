import { describe, expect, test } from "bun:test";

import { chainReviewURL, parseChainReviewFilter } from "./ChainReviewPage";

describe("parseChainReviewFilter", () => {
    test("defaults to the most-used chains first", () => {
        expect(parseChainReviewFilter({})).toEqual({
            page: 1,
            limit: 20,
            search: "",
            exchangeId: undefined,
            orderBy: "links",
            order: "desc",
        });
    });

    test("drops unknown sort keys and limits", () => {
        const filter = parseChainReviewFilter({
            orderBy: "price",
            limit: "7",
            order: "sideways",
        });

        expect(filter.orderBy).toBe("links");
        expect(filter.limit).toBe(20);
        expect(filter.order).toBe("desc");
    });

    test("an empty exchange select means every exchange", () => {
        expect(parseChainReviewFilter({ exchangeId: "" }).exchangeId).toBe(
            undefined,
        );
        expect(parseChainReviewFilter({ exchangeId: "5" }).exchangeId).toBe(5);
    });
});

describe("chainReviewURL", () => {
    test("round-trips through the parser", () => {
        const filter = parseChainReviewFilter({
            page: "2",
            limit: "50",
            search: " arbi ",
            exchangeId: "5",
            orderBy: "code",
            order: "asc",
        });

        const params = new URL(
            chainReviewURL("/chain-review", filter),
            "http://ui",
        ).searchParams;

        expect(params.get("search")).toBe("arbi");
        expect(parseChainReviewFilter(Object.fromEntries(params))).toEqual(
            filter,
        );
    });
});
