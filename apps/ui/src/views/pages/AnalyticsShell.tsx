import { lister } from "@arbitrator/sdk";

import { senderClient } from "../../sender.client";
import {
    AnalyticsFailuresPanel,
    parseFailureFilter,
    type FailureFilter,
    type FailureFilterInput,
} from "./AnalyticsFailuresPage";
import {
    AnalyticsTransferGapsPanel,
    parseTransferGapFilter,
    type TransferGapFilter,
    type TransferGapFilterInput,
} from "./AnalyticsPage";
import { type AnalyticsTab, AnalyticsTabs } from "./AnalyticsTabs";
import {
    AnalyticsUnpricedPanel,
    parseUnpricedFilter,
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

export const AnalyticsShell = async ({ view }: { view: AnalyticsView }) => {
    if (view.tab === "transfer-gaps") {
        return (
            <div class="flex flex-col gap-4">
                <AnalyticsTabs active={view.tab} />
                <AnalyticsTransferGapsPanel {...view.transferGaps} />
            </div>
        );
    }

    if (view.tab === "failures") {
        return (
            <div class="flex flex-col gap-4">
                <AnalyticsTabs active={view.tab} />
                <AnalyticsFailuresPanel filter={view.failures} />
            </div>
        );
    }

    const exchanges = await exchangeOptions();
    const exchangeIds = await startedExchangeIds(exchanges);

    return (
        <div class="flex flex-col gap-4">
            <AnalyticsTabs active={view.tab} />
            <AnalyticsUnpricedPanel
                filter={view.unpriced}
                exchangeIds={exchangeIds}
                exchanges={exchanges.map((exchange) => ({
                    id: exchange.id,
                    name: exchange.name,
                }))}
            />
        </div>
    );
};
