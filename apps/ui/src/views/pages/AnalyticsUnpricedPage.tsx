import {
    UnpricedOrderByOptions,
    UnpricedStateOptions,
} from "@arbitrator/lister/constants";
import type {
    UnpricedCoinList,
    UnpricedOrderBy,
    UnpricedState,
} from "@arbitrator/lister/types";
import { lister } from "@arbitrator/sdk";

import { apiErrorMessage, type ApiError } from "../../utils";
import { SearchIcon } from "../components/icons";
import { PageButton } from "../components/PageButton";
import { SortableHeader } from "../components/SortableHeader";
import {
    UNPRICED_STATE_LABELS,
    UnpricedCoinRow,
} from "../components/UnpricedCoinRow";

const LIMIT_OPTIONS = [10, 20, 50, 100];

/** Resolved unpriced-coins query: every field the UI round-trips. */
export type UnpricedFilter = {
    page: number;
    limit: number;
    search: string;
    state: UnpricedState[];
    exchangeId?: number;
    orderBy: UnpricedOrderBy;
    order: "asc" | "desc";
};

export type UnpricedFilterInput = {
    page?: string | number;
    limit?: string | number;
    search?: string;
    state?: string | string[];
    exchangeId?: string | number;
    orderBy?: string;
    order?: string;
};

function positiveInteger(value: string | number | undefined) {
    const number = Number(value);

    return Number.isInteger(number) && number > 0 ? number : undefined;
}

export function parseUnpricedFilter(
    input: UnpricedFilterInput,
): UnpricedFilter {
    const states = [input.state ?? []].flat();
    const limit = positiveInteger(input.limit);
    const orderBy = UnpricedOrderByOptions.find((key) => key === input.orderBy);

    return {
        page: positiveInteger(input.page) ?? 1,
        limit: limit && LIMIT_OPTIONS.includes(limit) ? limit : 20,
        search: input.search?.trim() ?? "",
        state: UnpricedStateOptions.filter((state) => states.includes(state)),
        exchangeId: positiveInteger(input.exchangeId),
        orderBy: orderBy ?? "cryptocurrency",
        order: input.order === "desc" ? "desc" : "asc",
    };
}

export function unpricedURL(path: string, filter: UnpricedFilter) {
    const params = new URLSearchParams();
    params.set("tab", "unpriced");
    params.set("page", String(filter.page));
    params.set("limit", String(filter.limit));
    params.set("search", filter.search);

    for (const state of filter.state) params.append("state", state);
    params.set(
        "exchangeId",
        filter.exchangeId ? String(filter.exchangeId) : "",
    );
    params.set("orderBy", filter.orderBy);
    params.set("order", filter.order);

    return `${path}?${params.toString()}`;
}

const FORM = "unpriced-filter";
const RESULTS = "unpriced-results";
const INDICATOR = "#unpriced-indicator";

export type UnpricedResult = {
    data: UnpricedCoinList | null;
    error: ApiError;
};

export async function loadUnpricedCoins(
    filter: UnpricedFilter,
    exchangeIds: number[],
): Promise<UnpricedResult> {
    const { data, error } = await lister.analytics["unpriced-coins"].get({
        query: {
            page: filter.page,
            limit: filter.limit,
            search: filter.search,
            orderBy: filter.orderBy,
            order: filter.order,
            state: filter.state,
            exchangeIds,
            exchangeId: filter.exchangeId || undefined,
        },
    });

    return { data: data ?? null, error };
}

const countId = (state: UnpricedState) => `unpriced-count-${state}`;

const StateCount = ({
    state,
    count,
}: {
    state: UnpricedState;
    count?: number;
}) => (
    <span id={countId(state)} class="tabular-nums text-base-content/60" safe>
        {count ?? ""}
    </span>
);

export const UnpricedCountPartials = ({ result }: { result: UnpricedResult }) =>
    result.data ? (
        <>
            {UnpricedStateOptions.map((state) => (
                <hx-partial
                    hx-target={`#${countId(state)}`}
                    hx-swap="outerHTML"
                >
                    <StateCount
                        state={state}
                        count={result.data!.counts[state]}
                    />
                </hx-partial>
            ))}
        </>
    ) : (
        ""
    );

export const UnpricedFilterBar = async ({
    filter,
    counts,
    exchanges,
}: {
    filter: UnpricedFilter;
    counts?: Record<UnpricedState, number>;
    exchanges: Array<{ id: number; name: string }>;
}) => (
    <form
        id={FORM}
        hx-get="/analytics/unpriced/list"
        hx-target={`#${RESULTS}`}
        hx-swap="outerMorph"
        hx-trigger="submit, input delay:300ms"
        hx-sync="this:replace"
        hx-indicator={INDICATOR}
        class="relative flex flex-col gap-3"
    >
        <span
            id="unpriced-indicator"
            class="htmx-indicator loading loading-spinner loading-xs absolute -right-2 -top-2"
        ></span>

        <div class="flex flex-wrap items-center gap-2">
            <label class="input min-w-0 w-full sm:w-72">
                <span class="sr-only">Search coins and exchanges</span>
                <SearchIcon />
                <input
                    type="search"
                    name="search"
                    value={filter.search}
                    placeholder="Search"
                    autocomplete="off"
                />
            </label>

            <label class="select w-full sm:w-40">
                <span class="sr-only">Exchange</span>
                <select name="exchangeId">
                    <option value="" selected={!filter.exchangeId}>
                        All exchanges
                    </option>
                    {exchanges.map((exchange) => (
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
        </div>

        <fieldset class="flex flex-wrap items-center gap-2">
            <legend class="sr-only">
                States to show (none checked shows every state)
            </legend>
            {UnpricedStateOptions.map((state) => (
                <label class="btn btn-sm btn-ghost gap-2 border-base-300 font-normal has-checked:btn-active has-checked:border-base-content/30">
                    <input
                        type="checkbox"
                        class="sr-only"
                        name="state"
                        value={state}
                        checked={filter.state.includes(state)}
                    />
                    <span safe>{UNPRICED_STATE_LABELS[state]}</span>
                    <StateCount state={state} count={counts?.[state]} />
                </label>
            ))}
        </fieldset>
    </form>
);

export const UnpricedResults = ({
    filter,
    result,
}: {
    filter: UnpricedFilter;
    result: UnpricedResult;
}) => {
    const { data, error } = result;

    if (error || !data) {
        const message = apiErrorMessage(error);

        return (
            <div id={RESULTS} class="flex flex-col gap-2">
                <div class="alert alert-error" role="alert">
                    <span>Unable to load unpriced coins.</span>
                    {message ? <span safe>{message}</span> : null}
                </div>
            </div>
        );
    }

    const hasRows = data.data.length > 0;

    const filtered =
        filter.search !== "" ||
        filter.state.length > 0 ||
        filter.exchangeId !== undefined;

    const header = {
        form: FORM,
        url: "/analytics/unpriced/list",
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
                                field="exchangeSymbol"
                                name="Symbol"
                                class="hidden sm:table-cell"
                            >
                                Symbol
                            </SortableHeader>
                            <SortableHeader
                                {...header}
                                field="state"
                                name="State"
                                class="hidden md:table-cell"
                            >
                                State
                            </SortableHeader>
                            <th class="hidden text-right lg:table-cell">
                                Buy price
                            </th>
                            <th class="hidden text-right lg:table-cell">
                                Sell price
                            </th>
                            <th class="w-12">
                                <span class="sr-only">Actions</span>
                            </th>
                        </tr>
                    </thead>
                    <tbody id="unpriced-table-body">
                        {hasRows ? (
                            data.data.map((coin) => (
                                <UnpricedCoinRow {...coin} />
                            ))
                        ) : (
                            <tr id="unpriced-table-empty">
                                <td colspan="7" class="py-16 text-center">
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
                                                No matching unpriced coins
                                            </p>
                                            <a
                                                href="/analytics?tab=unpriced"
                                                class="btn btn-sm mt-4"
                                            >
                                                Clear filters
                                            </a>
                                        </>
                                    ) : (
                                        <p class="font-medium">
                                            Every streamed coin has both sides
                                            priced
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

export const AnalyticsUnpricedPanel = async ({
    filter,
    exchangeIds,
    exchanges,
}: {
    filter: UnpricedFilter;
    exchangeIds: number[];
    exchanges: Array<{ id: number; name: string }>;
}) => {
    const result = await loadUnpricedCoins(filter, exchangeIds);

    return (
        <section id="unpriced-list" class="w-full">
            <div class="card w-full bg-base-100 shadow-sm">
                <div class="card-body gap-4 p-3 sm:p-6">
                    {exchangeIds.length < 2 ? (
                        <div class="alert alert-info" role="status">
                            <span>
                                Start at least two exchanges on the Workers page
                                to stream orderbooks and detect unpriced coins.
                            </span>
                        </div>
                    ) : null}
                    <UnpricedFilterBar
                        filter={filter}
                        counts={result.data?.counts}
                        exchanges={exchanges}
                    />
                    <UnpricedResults filter={filter} result={result} />
                </div>
            </div>
        </section>
    );
};
