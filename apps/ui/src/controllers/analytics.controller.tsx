import { Elysia, redirect, t } from "elysia";

import { BaseLayout } from "../helpers/BaseLayout";
import { clientsPlugin } from "../plugins/clients";
import { htmx } from "../plugins/htmx";
import { PageHeading } from "../views/components/PageHeading";
import { PageToolbar } from "../views/components/PageToolbar";
import {
    FailureResults,
    failuresURL,
    loadFailures,
    parseFailureFilter,
} from "../views/pages/AnalyticsFailuresPage";
import {
    TransferGapToolbarPartials,
    loadTransferGaps,
    parseTransferGapFilter,
    TransferGapResults,
    transferGapURL,
} from "../views/pages/AnalyticsPage";
import {
    exchangeOptions,
    parseAnalyticsView,
    renderAnalytics,
    startedExchangeIds,
} from "../views/pages/AnalyticsShell";
import { parseAnalyticsTab } from "../views/pages/AnalyticsTabs";
import {
    loadUnpricedCoins,
    parseUnpricedFilter,
    UnpricedToolbarPartials,
    UnpricedResults,
    unpricedURL,
} from "../views/pages/AnalyticsUnpricedPage";

const analyticsQuery = t.Object({
    tab: t.Optional(t.String()),
    page: t.Optional(t.String()),
    limit: t.Optional(t.String()),
    search: t.Optional(t.String()),
    issue: t.Optional(t.Array(t.String())),
    state: t.Optional(t.Array(t.String())),
    exchangeId: t.Optional(t.String()),
    chainId: t.Optional(t.String()),
    orderBy: t.Optional(t.String()),
    order: t.Optional(t.String()),
    exchange: t.Optional(t.String()),
});

const activeTab = (tab: string | undefined) => parseAnalyticsTab(tab);

const activeTabURL = (
    query: Parameters<typeof parseTransferGapFilter>[0] &
        Parameters<typeof parseFailureFilter>[0] &
        Parameters<typeof parseUnpricedFilter>[0] & { tab?: string },
) => {
    const tab = activeTab(query.tab);

    if (tab === "transfer-gaps") {
        return transferGapURL("/analytics", parseTransferGapFilter(query));
    }

    if (tab === "failures") {
        return failuresURL("/analytics", parseFailureFilter(query));
    }

    return unpricedURL("/analytics", parseUnpricedFilter(query));
};

export const AnalyticsController = new Elysia({
    name: "analytics",
    tags: ["analytics"],
})
    .use(clientsPlugin)
    .use(htmx())

    .get("/analytics", { query: analyticsQuery }, async ({ query, hx }) => {
        const tab = activeTab(query.tab);
        const view = parseAnalyticsView(tab, query);
        hx.pushURL(activeTabURL(query));

        const { toolbar, content } = await renderAnalytics(view);

        if (!hx.isHTMX) {
            return (
                <BaseLayout
                    title="Arbitrator - Analytics"
                    heading="Analytics"
                    toolbar={toolbar}
                >
                    {content}
                </BaseLayout>
            );
        }

        return (
            <>
                <PageHeading heading="Analytics" oob />
                <title>Analytics</title>
                <PageToolbar oob>{toolbar}</PageToolbar>
                {content}
            </>
        );
    })

    .get(
        "/analytics/list",
        { query: analyticsQuery },
        async ({ query, hx }) => {
            const filter = parseTransferGapFilter(query);
            const url = transferGapURL("/analytics", filter);
            hx.pushURL(url);

            if (!hx.isHTMX) return redirect(url);

            const result = await loadTransferGaps(filter);

            return (
                <>
                    <TransferGapResults filter={filter} result={result} />
                    <TransferGapToolbarPartials
                        filter={filter}
                        result={result}
                    />
                </>
            );
        },
    )

    .get(
        "/analytics/failures/list",
        { query: analyticsQuery },
        async ({ query, hx }) => {
            const filter = parseFailureFilter(query);
            const url = failuresURL("/analytics", filter);
            hx.pushURL(url);

            if (!hx.isHTMX) return redirect(url);

            const result = await loadFailures();

            return <FailureResults filter={filter} result={result} />;
        },
    )

    .get(
        "/analytics/unpriced/list",
        { query: analyticsQuery },
        async ({ query, hx }) => {
            const filter = parseUnpricedFilter(query);
            const url = unpricedURL("/analytics", filter);
            hx.pushURL(url);

            if (!hx.isHTMX) return redirect(url);

            const exchanges = await exchangeOptions();
            const exchangeIds = await startedExchangeIds(exchanges);
            const result = await loadUnpricedCoins(filter, exchangeIds);

            return (
                <>
                    <UnpricedResults filter={filter} result={result} />
                    <UnpricedToolbarPartials filter={filter} result={result} />
                </>
            );
        },
    );
