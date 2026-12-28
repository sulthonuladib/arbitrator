import { lister } from "@arbitrator/sdk";

import { senderClient } from "../../sender.client";
import {
    AnalyticsFailuresPanel,
    failingExchanges,
    FailureFilterBar,
    loadFailures,
    parseFailureFilter,
    type FailureFilter,
    type FailureFilterInput,
} from "./AnalyticsFailuresPage";
import {
    AnalyticsTransferGapsPanel,
    loadTransferGaps,
    parseTransferGapFilter,
    TransferGapFilterBar,
    type TransferGapFilter,
    type TransferGapFilterInput,
} from "./AnalyticsPage";
import { type AnalyticsTab, AnalyticsTabs } from "./AnalyticsTabs";
import {
    AnalyticsUnpricedPanel,
    loadUnpricedCoins,
    parseUnpricedFilter,
    UnpricedFilterBar,
    type UnpricedFilter,
    type UnpricedFilterInput,
} from "./AnalyticsUnpricedPage";

export type AnalyticsQueryInput = TransferGapFilterInput &
    FailureFilterInput &
    UnpricedFilterInput;

export type AnalyticsView = {
    tab: AnalyticsTab;
    transferGaps: TransferGapFilter;
    failures: FailureFilter;
    unpriced: UnpricedFilter;
};

export function parseAnalyticsView(
    tab: AnalyticsTab,
    query: AnalyticsQueryInput,
): AnalyticsView {
    return {
        tab,
        transferGaps: parseTransferGapFilter(query),
        failures: parseFailureFilter(query),
        unpriced: parseUnpricedFilter(query),
    };
}

/** The started exchanges whose streamed subscriptions the unpriced tab checks. */
export async function startedExchangeIds(
    exchanges: Array<{ id: number; name: string; slug: string }>,
): Promise<number[]> {
    const { data, error } = await senderClient.exchanges.get();

    if (error || !data) return [];

    const wanted = new Set(data.started);

    return exchanges
        .values()
        .filter((exchange) => wanted.has(exchange.slug))
        .map((exchange) => exchange.id)
        .toArray();
}

export async function exchangeOptions() {
    const { data, error } = await lister.exchange.get({
        query: { limit: -1, orderBy: "name", order: "asc" },
    });

    if (error || !data) return [];

    return data.data;
}

/**
 * The navbar toolbar and the page body, rendered from one load: the toolbar's
 * counts and options come from the same data as the results.
 */
export async function renderAnalytics(view: AnalyticsView) {
    if (view.tab === "transfer-gaps") {
        const filter = view.transferGaps;
        const result = await loadTransferGaps(filter);

        return {
            toolbar: (
                <>
                    <AnalyticsTabs active={view.tab} />
                    <TransferGapFilterBar
                        filter={filter}
                        counts={result.data?.counts}
                    />
                </>
            ),
            content: (
                <AnalyticsTransferGapsPanel filter={filter} result={result} />
            ),
        };
    }

    if (view.tab === "failures") {
        const filter = view.failures;
        const result = await loadFailures();

        return {
            toolbar: (
                <>
                    <AnalyticsTabs active={view.tab} />
                    <FailureFilterBar
                        filter={filter}
                        exchanges={failingExchanges(result)}
                    />
                </>
            ),
            content: <AnalyticsFailuresPanel filter={filter} result={result} />,
        };
    }

    const filter = view.unpriced;
    const exchanges = await exchangeOptions();
    const exchangeIds = await startedExchangeIds(exchanges);
    const result = await loadUnpricedCoins(filter, exchangeIds);

    return {
        toolbar: (
            <>
                <AnalyticsTabs active={view.tab} />
                <UnpricedFilterBar
                    filter={filter}
                    counts={result.data?.counts}
                    exchanges={exchanges}
                />
            </>
        ),
        content: (
            <AnalyticsUnpricedPanel
                filter={filter}
                result={result}
                streaming={exchangeIds.length >= 2}
            />
        ),
    };
}
