import { Elysia, redirect, t } from "elysia";

import { BaseLayout } from "../helpers/BaseLayout";
import { clientsPlugin } from "../plugins/clients";
import { htmx } from "../plugins/htmx";
import { PageHeading } from "../views/components/PageHeading";
import {
    AnalyticsPage,
    IssueCountPartials,
    loadTransferGaps,
    parseTransferGapFilter,
    TransferGapResults,
    transferGapURL,
} from "../views/pages/AnalyticsPage";

/**
 * Loose query: the browser sends strings, an empty select for "All", and
 * `issue` once per checked box. `parseTransferGapFilter` normalises it.
 */
const analyticsQuery = t.Object({
    page: t.Optional(t.String()),
    limit: t.Optional(t.String()),
    search: t.Optional(t.String()),
    issue: t.Optional(t.Array(t.String())),
    exchangeId: t.Optional(t.String()),
    chainId: t.Optional(t.String()),
    orderBy: t.Optional(t.String()),
    order: t.Optional(t.String()),
});

export const AnalyticsController = new Elysia({
    name: "analytics",
    tags: ["analytics"],
})
    .use(clientsPlugin)
    .use(htmx())

    .get("/analytics", { query: analyticsQuery }, ({ query, hx }) => {
        const filter = parseTransferGapFilter(query);
        hx.pushURL(transferGapURL("/analytics", filter));

        if (!hx.isHTMX) {
            return (
                <BaseLayout title="Arbitrator - Analytics" heading="Analytics">
                    <AnalyticsPage {...filter} />
                </BaseLayout>
            );
        }

        return (
            <>
                <PageHeading heading="Analytics" oob />
                <title>Analytics</title>
                <AnalyticsPage {...filter} />
            </>
        );
    })

    .get(
        "/analytics/list",
        { query: analyticsQuery },
        async ({ query, hx }) => {
            const filter = parseTransferGapFilter(query);
            hx.pushURL(transferGapURL("/analytics", filter));

            if (!hx.isHTMX) {
                return redirect(transferGapURL("/analytics", filter));
            }

            const result = await loadTransferGaps(filter);

            return (
                <>
                    <TransferGapResults filter={filter} result={result} />
                    <IssueCountPartials result={result} />
                </>
            );
        },
    );
