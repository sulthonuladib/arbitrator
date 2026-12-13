import {
    TransferGapIssueOptions,
    TransferGapOrderByOptions,
} from "@arbitrator/lister/constants";
import type {
    TransferGapIssue,
    TransferGapList,
    TransferGapOrderBy,
} from "@arbitrator/lister/types";
import { lister } from "@arbitrator/sdk";

import { apiErrorMessage, type ApiError } from "../../utils";
import { SearchIcon } from "../components/icons";
import { PageButton } from "../components/PageButton";
import { SortableHeader } from "../components/SortableHeader";
import {
    TRANSFER_GAP_ISSUE_LABELS,
    TransferGapRow,
} from "../components/TransferGapRow";

const LIMIT_OPTIONS = [10, 20, 50, 100];

/** The resolved analytics query: every field the UI round-trips. */
export type TransferGapFilter = {
    page: number;
    limit: number;
    search: string;
    issue: TransferGapIssue[];
    exchangeId?: number;
    chainId?: number;
    orderBy: TransferGapOrderBy;
    order: "asc" | "desc";
};

/** What the browser sends: strings, and `issue` once per checked box. */
export type TransferGapFilterInput = {
    page?: string | number;
    limit?: string | number;
    search?: string;
    issue?: string | string[];
    exchangeId?: string | number;
    chainId?: string | number;
    orderBy?: string;
    order?: string;
};

function positiveInteger(value: string | number | undefined) {
    const number = Number(value);

    return Number.isInteger(number) && number > 0 ? number : undefined;
}

/**
 * Lenient parse of the page query: unknown issues and sort keys are dropped,
 * and an empty "All exchanges" / "All chains" select means no filter.
 */
export function parseTransferGapFilter(
    input: TransferGapFilterInput,
): TransferGapFilter {
    const issues = [input.issue ?? []].flat();
    const limit = positiveInteger(input.limit);

    const orderBy = TransferGapOrderByOptions.find(
        (key) => key === input.orderBy,
    );

    return {
        page: positiveInteger(input.page) ?? 1,
        limit: limit && LIMIT_OPTIONS.includes(limit) ? limit : 20,
        search: input.search?.trim() ?? "",
        issue: TransferGapIssueOptions.filter((issue) =>
            issues.includes(issue),
        ),
        exchangeId: positiveInteger(input.exchangeId),
        chainId: positiveInteger(input.chainId),
        orderBy: orderBy ?? "disabledAt",
        order: input.order === "asc" ? "asc" : "desc",
    };
}

/** `?a=1&issue=x&issue=y`: repeated keys for the issue checkboxes. */
export function transferGapURL(path: string, filter: TransferGapFilter) {
    const params = new URLSearchParams();
    params.set("page", String(filter.page));
    params.set("limit", String(filter.limit));
    params.set("search", filter.search);

    for (const issue of filter.issue) params.append("issue", issue);
    params.set(
        "exchangeId",
        filter.exchangeId ? String(filter.exchangeId) : "",
    );
    params.set("chainId", filter.chainId ? String(filter.chainId) : "");
    params.set("orderBy", filter.orderBy);
    params.set("order", filter.order);

    return `${path}?${params.toString()}`;
}

const FORM = "transfer-gap-filter";
const RESULTS = "transfer-gap-results";
const INDICATOR = "#transfer-gap-indicator";

type TransferGapResult = {
    data: TransferGapList | null;
    error: ApiError;
};

/** One lister read per render: the table and the chip counts share it. */
export async function loadTransferGaps(
    filter: TransferGapFilter,
): Promise<TransferGapResult> {
    const { data, error } = await lister.analytics["transfer-gaps"].get({
        query: {
            page: filter.page,
            limit: filter.limit,
            search: filter.search,
            orderBy: filter.orderBy,
            order: filter.order,
            // Eden drops undefined query values; an empty array adds nothing.
            issue: filter.issue,
            exchangeId: filter.exchangeId || undefined,
            chainId: filter.chainId || undefined,
        },
    });

    return { data: data ?? null, error };
}

const countId = (issue: TransferGapIssue) => `transfer-gap-count-${issue}`;

/** Count inside an issue chip; `hx-partial` refreshes it after each list swap. */
const IssueCount = ({
    issue,
    count,
}: {
    issue: TransferGapIssue;
    count?: number;
}) => (
    <span id={countId(issue)} class="tabular-nums text-base-content/60" safe>
        {count ?? ""}
    </span>
);

/** Out-of-band count updates for a list response (the chips are static). */
export const IssueCountPartials = ({
    result,
}: {
    result: TransferGapResult;
}) =>
    result.data ? (
        <>
            {TransferGapIssueOptions.map((issue) => (
                <hx-partial
                    hx-target={`#${countId(issue)}`}
                    hx-swap="outerHTML"
                >
                    <IssueCount
                        issue={issue}
                        count={result.data!.counts[issue]}
                    />
                </hx-partial>
            ))}
        </>
    ) : (
        ""
    );

/**
 * Static filter bar: a list request never re-renders it, so the search keeps
 * its caret. Exchange and chain options are loaded once with the page.
 */
const TransferGapFilterBar = async ({
    filter,
    counts,
}: {
    filter: TransferGapFilter;
    counts?: Record<TransferGapIssue, number>;
}) => {
    const [exchanges, chains] = await Promise.all([
        lister.exchange.get({
            query: { limit: -1, orderBy: "name", order: "asc" },
        }),
        lister.chain.get({
            query: { limit: -1, orderBy: "name", order: "asc" },
        }),
    ]);

    return (
        <form
            id={FORM}
            hx-get="/analytics/list"
            hx-target={`#${RESULTS}`}
            hx-swap="outerMorph"
            hx-trigger="submit, input delay:300ms"
            hx-sync="this:replace"
            hx-indicator={INDICATOR}
            class="relative flex flex-col gap-3"
        >
            <span
                id="transfer-gap-indicator"
                class="htmx-indicator loading loading-spinner loading-xs absolute -right-2 -top-2"
            ></span>

            <div class="flex flex-wrap items-center gap-2">
                <label class="input min-w-0 w-full sm:w-auto sm:flex-1">
                    <span class="sr-only">
                        Search coins, exchanges and chains
                    </span>
                    <SearchIcon />
                    <input
                        type="search"
                        name="search"
                        value={filter.search}
                        placeholder="Search"
                        autocomplete="off"
                    />
                </label>

                <label class="select w-[calc(50%-0.25rem)] sm:w-40">
                    <span class="sr-only">Exchange</span>
                    <select name="exchangeId">
                        <option value="" selected={!filter.exchangeId}>
                            All exchanges
                        </option>
                        {(exchanges.data?.data ?? []).map((exchange) => (
                            <option
                                value={exchange.id.toString()}
                                selected={filter.exchangeId === exchange.id}
                                safe
                            >
                                {exchange.name}
                            </option>
                        ))}
                    </select>
                </label>

                <label class="select w-[calc(50%-0.25rem)] sm:w-40">
                    <span class="sr-only">Chain</span>
                    <select name="chainId">
                        <option value="" selected={!filter.chainId}>
                            All chains
                        </option>
                        {(chains.data?.data ?? []).map((chain) => (
                            <option
                                value={chain.id.toString()}
                                selected={filter.chainId === chain.id}
                                safe
                            >
                                {`${chain.name} (${chain.code})`}
                            </option>
                        ))}
                    </select>
                </label>
            </div>

            <fieldset class="flex flex-wrap items-center gap-2">
                <legend class="sr-only">
                    Issues to show (none checked shows every issue)
                </legend>
                {TransferGapIssueOptions.map((issue) => (
                    <label class="btn btn-sm btn-ghost gap-2 border-base-300 font-normal has-checked:btn-active has-checked:border-base-content/30">
                        <input
                            type="checkbox"
                            class="sr-only"
                            name="issue"
                            value={issue}
                            checked={filter.issue.includes(issue)}
                        />
                        <span safe>{TRANSFER_GAP_ISSUE_LABELS[issue]}</span>
                        <IssueCount issue={issue} count={counts?.[issue]} />
                    </label>
                ))}
            </fieldset>
        </form>
    );
};

/**
 * The swap unit: `GET /analytics/list` returns exactly this element. The
 * hidden sort and limit inputs live here (see UI_GUIDE "Sorting").
 */
export const TransferGapResults = ({
    filter,
    result,
}: {
    filter: TransferGapFilter;
    result: TransferGapResult;
}) => {
    const { data, error } = result;

    if (error || !data) {
        const message = apiErrorMessage(error);

        return (
            <div id={RESULTS} class="flex flex-col gap-2">
                <div class="alert alert-error" role="alert">
                    <span>Unable to load transfer gaps.</span>
                    {message ? <span safe>{message}</span> : null}
                </div>
            </div>
        );
    }

    const hasRows = data.data.length > 0;

    const filtered =
        filter.search !== "" ||
        filter.issue.length > 0 ||
        filter.exchangeId !== undefined ||
        filter.chainId !== undefined;

    const header = {
        form: FORM,
        url: "/analytics/list",
        target: `#${RESULTS}`,
        indicator: INDICATOR,
        orderBy: filter.orderBy,
        order: filter.order,
    };

    return (
        <div id={RESULTS} class="flex flex-col gap-3">
            <input
                type="hidden"
                form={FORM}
                name="orderBy"
                value={filter.orderBy}
            />
            <input
                type="hidden"
                form={FORM}
                name="order"
                value={filter.order}
            />

            <div class="overflow-x-auto w-full">
                <table class="table w-full table-pin-rows [&_td]:px-2 [&_th]:px-2 sm:[&_td]:px-3 sm:[&_th]:px-3">
                    <thead>
                        <tr>
                            <SortableHeader
                                {...header}
                                field="cryptocurrency"
                                name="Coin"
                            >
                                Coin
                            </SortableHeader>
                            <SortableHeader
                                {...header}
                                field="exchange"
                                name="Exchange"
                                class="hidden sm:table-cell"
                            >
                                Exchange
                            </SortableHeader>
                            <SortableHeader
                                {...header}
                                field="chain"
                                name="Chain"
                                class="hidden sm:table-cell"
                            >
                                Chain
                            </SortableHeader>
                            <SortableHeader
                                {...header}
                                field="tradeDisabledAt"
                                name="Trade disabled at"
                                class="hidden lg:table-cell"
                            >
                                Trade
                            </SortableHeader>
                            <SortableHeader
                                {...header}
                                field="depositDisabledAt"
                                name="Deposit disabled at"
                                class="hidden lg:table-cell"
                            >
                                Deposit
                            </SortableHeader>
                            <SortableHeader
                                {...header}
                                field="withdrawDisabledAt"
                                name="Withdraw disabled at"
                                class="hidden lg:table-cell"
                            >
                                Withdraw
                            </SortableHeader>
                            <SortableHeader
                                {...header}
                                field="disabledAt"
                                name="Last disabled"
                                class="hidden md:table-cell"
                            >
                                Disabled
                            </SortableHeader>
                            <th class="w-12">
                                <span class="sr-only">Actions</span>
                            </th>
                        </tr>
                    </thead>
                    <tbody id="transfer-gap-table-body">
                        {hasRows ? (
                            data.data.map((gap) => <TransferGapRow {...gap} />)
                        ) : (
                            <tr id="transfer-gap-table-empty">
                                <td colspan="8" class="py-16 text-center">
                                    {data.meta.items > 0 ? (
                                        <>
                                            <p class="font-medium">
                                                This page is past the last
                                                result
                                            </p>
                                            <div class="mt-4">
                                                <PageButton
                                                    form={FORM}
                                                    page={1}
                                                    disabled={false}
                                                >
                                                    Go to first page
                                                </PageButton>
                                            </div>
                                        </>
                                    ) : filtered ? (
                                        <>
                                            <p class="font-medium">
                                                No matching transfer gaps
                                            </p>
                                            <a
                                                href="/analytics"
                                                class="btn btn-sm mt-4"
                                            >
                                                Clear filters
                                            </a>
                                        </>
                                    ) : (
                                        <p class="font-medium">
                                            Every listing has a working transfer
                                            route
                                        </p>
                                    )}
                                </td>
                            </tr>
                        )}
                    </tbody>
                </table>
            </div>

            {hasRows ? (
                <div class="flex flex-wrap items-center justify-between gap-3">
                    <div class="flex items-center gap-3 text-sm text-base-content/70">
                        <span>
                            <span class="tabular-nums" safe>
                                {data.meta.from}
                            </span>
                            –
                            <span class="tabular-nums" safe>
                                {data.meta.to}
                            </span>{" "}
                            of{" "}
                            <span class="tabular-nums" safe>
                                {data.meta.items}
                            </span>
                        </span>
                        <label class="select select-sm w-24">
                            <span class="sr-only">Rows per page</span>
                            <select name="limit" form={FORM}>
                                {LIMIT_OPTIONS.map((option) => (
                                    <option
                                        value={option.toString()}
                                        selected={filter.limit === option}
                                    >
                                        {option} rows
                                    </option>
                                ))}
                            </select>
                        </label>
                    </div>
                    {data.meta.pages > 1 ? (
                        <div class="join">
                            <PageButton
                                form={FORM}
                                page={data.meta.page - 1}
                                disabled={!data.meta.hasPreviousPage}
                            >
                                Previous
                            </PageButton>
                            <button
                                type="button"
                                disabled
                                class="join-item btn btn-sm sm:btn-md"
                            >
                                <span class="tabular-nums" safe>
                                    {`${data.meta.page} / ${data.meta.pages}`}
                                </span>
                            </button>
                            <PageButton
                                form={FORM}
                                page={data.meta.page + 1}
                                disabled={!data.meta.hasNextPage}
                            >
                                Next
                            </PageButton>
                        </div>
                    ) : null}
                </div>
            ) : (
                <input
                    type="hidden"
                    form={FORM}
                    name="limit"
                    value={filter.limit.toString()}
                />
            )}
        </div>
    );
};

export const AnalyticsPage = async (filter: TransferGapFilter) => {
    const result = await loadTransferGaps(filter);

    return (
        <section id="transfer-gap-list" class="w-full">
            <div class="card w-full bg-base-100 shadow-sm">
                <div class="card-body gap-4 p-3 sm:p-6">
                    <TransferGapFilterBar
                        filter={filter}
                        counts={result.data?.counts}
                    />
                    <TransferGapResults filter={filter} result={result} />
                </div>
            </div>
        </section>
    );
};
