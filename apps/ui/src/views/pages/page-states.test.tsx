import { describe, expect, test } from "bun:test";

import {
    FailureResults,
    parseFailureFilter,
    type FailureResult,
} from "./AnalyticsFailuresPage";
import { parseTransferGapFilter, TransferGapResults } from "./AnalyticsPage";
import { RoutingSettings, type SettingsExchange } from "./SettingsPage";

const exchange = (id: number, name: string): SettingsExchange => ({
    id,
    name,
    slug: name.toLowerCase(),
    logo: "",
    baseCurrency: "usdt",
});

const failures = (message: string): FailureResult => ({
    rows: [
        {
            exchangeSlug: "htx",
            exchange: { name: "HTX", logo: "" },
            cmcId: 1,
            symbol: "BTC",
            message,
            count: 1,
            firstAt: "2026-12-01T00:00:00.000Z",
            lastAt: "2026-12-01T00:00:00.000Z",
        },
    ],
    exchangeErrors: [],
    error: null,
    unreachable: false,
});

describe("analytics results", () => {
    test("a failed load offers a retry that keeps the filters", async () => {
        const html = (
            <TransferGapResults
                filter={parseTransferGapFilter({ search: "btc", page: "2" })}
                result={{ data: null, error: null }}
            />
        );

        expect(html).toContain("Try again");
        expect(html).toMatch(/hx-get="\/analytics\/list\?[^"]*page=2/);
        expect(html).toContain("search=btc");
    });

    test("failures name the exchange, find it and escape its message", async () => {
        const result = failures("rejected <b>bad</b>");

        const html = (
            <FailureResults
                filter={parseFailureFilter({ search: "HTX" })}
                result={result}
            />
        );

        expect(html).toContain("<span>HTX</span>");
        expect(html).toContain("rejected &lt;b&gt;bad&lt;/b&gt;");
    });
});

describe("routing settings", () => {
    const exchanges = [exchange(1, "A<b>"), exchange(2, "Beta")];

    test("a disabled route can be enabled by name", async () => {
        const html = (
            <RoutingSettings
                settings={{
                    minimumSearchVolume: 1,
                    disabledRoutingPairs: ["1:2"],
                }}
                exchanges={exchanges}
                focus
            />
        );

        expect(html).toContain("autofocus");
        expect(html).toContain('aria-label="Enable route A<b> ↔ Beta"');
        expect(html).not.toContain(">A<b>");
    });

    test("no disabled routes says so", async () => {
        const html = (
            <RoutingSettings
                settings={{ minimumSearchVolume: 1, disabledRoutingPairs: [] }}
                exchanges={exchanges}
            />
        );

        expect(html).toContain("No disabled routes.");
        expect(html).not.toContain("autofocus");
    });
});
