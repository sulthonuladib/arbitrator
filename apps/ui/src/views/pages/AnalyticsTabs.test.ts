import { describe, expect, test } from "bun:test";

import { parseFailureFilter, failuresURL } from "./AnalyticsFailuresPage";
import { parseAnalyticsTab } from "./AnalyticsTabs";
import { parseUnpricedFilter, unpricedURL } from "./AnalyticsUnpricedPage";

describe("analytics tabs", () => {
    test("unknown or missing tab falls back to transfer gaps", () => {
        expect(parseAnalyticsTab(undefined)).toBe("transfer-gaps");
        expect(parseAnalyticsTab("nope")).toBe("transfer-gaps");
        expect(parseAnalyticsTab("failures")).toBe("failures");
        expect(parseAnalyticsTab("unpriced")).toBe("unpriced");
    });
});

describe("unpriced filter", () => {
    test("keeps known states and drops unknown ones", () => {
        const filter = parseUnpricedFilter({
            state: ["no-message", "bogus"],
            exchangeId: "3",
            limit: "50",
            orderBy: "exchange",
            order: "desc",
        });

        expect(filter).toEqual({
            page: 1,
            limit: 50,
            search: "",
            state: ["no-message"],
            exchangeId: 3,
            orderBy: "exchange",
            order: "desc",
        });
    });

    test("round-trips through the URL with the tab pinned", () => {
        const filter = parseUnpricedFilter({
            page: "2",
            limit: "10",
            search: "btc",
            state: ["no-liquidity", "one-sided"],
            orderBy: "state",
            order: "desc",
        });

        const url = unpricedURL("/analytics", filter);
        const params = new URL(url, "http://x").searchParams;

        expect(params.get("tab")).toBe("unpriced");
        expect(params.get("page")).toBe("2");
        expect(params.getAll("state")).toEqual(["no-liquidity", "one-sided"]);
        expect(
            parseUnpricedFilter({
                page: params.get("page") ?? undefined,
                limit: params.get("limit") ?? undefined,
                search: params.get("search") ?? undefined,
                state: params.getAll("state"),
                orderBy: params.get("orderBy") ?? undefined,
                order: params.get("order") ?? undefined,
            }),
        ).toEqual(filter);
    });
});

describe("failure filter", () => {
    test("URL keeps the failures tab and exchange", () => {
        const filter = parseFailureFilter({
            page: "3",
            search: " rejected ",
            exchange: "binance",
        });

        const params = new URL(failuresURL("/analytics", filter), "http://x")
            .searchParams;

        expect(params.get("tab")).toBe("failures");
        expect(params.get("exchange")).toBe("binance");
        expect(params.get("search")).toBe("rejected");
    });
});
