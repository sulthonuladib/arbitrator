import type { ExchangeError, SubscriptionFailure } from "@arbitrator/contracts";
import type { CryptocurrencySelect } from "@arbitrator/lister/types";
import { lister } from "@arbitrator/sdk";

import { senderClient } from "../../sender.client";
import { apiErrorMessage, type ApiError } from "../../utils";
import { SearchIcon } from "../components/icons";
import { PageButton } from "../components/PageButton";

const LIMIT_OPTIONS = [10, 20, 50, 100];

/** Resolved failure query: the list is small and in-memory, so no sorting. */
export type FailureFilter = {
    page: number;
    limit: number;
    search: string;
    exchange?: string;
};

export type FailureFilterInput = {
    page?: string | number;
    limit?: string | number;
    search?: string;
    exchange?: string;
};

function positiveInteger(value: string | number | undefined) {
    const number = Number(value);

    return Number.isInteger(number) && number > 0 ? number : undefined;
}

export function parseFailureFilter(input: FailureFilterInput): FailureFilter {
    const limit = positiveInteger(input.limit);

    return {
        page: positiveInteger(input.page) ?? 1,
        limit: limit && LIMIT_OPTIONS.includes(limit) ? limit : 20,
        search: input.search?.trim() ?? "",
        exchange: input.exchange?.trim() || undefined,
    };
}

export function failuresURL(path: string, filter: FailureFilter) {
    const params = new URLSearchParams();
    params.set("tab", "failures");
    params.set("page", String(filter.page));
    params.set("limit", String(filter.limit));
    params.set("search", filter.search);
    params.set("exchange", filter.exchange ?? "");

    return `${path}?${params.toString()}`;
}

const FORM = "failure-filter";
const RESULTS = "failure-results";
const INDICATOR = "#failure-indicator";

export type FailureRow = SubscriptionFailure & {
    coin?: CryptocurrencySelect;
};

export type FailureResult = {
    rows: FailureRow[];
    exchangeErrors: ExchangeError[];
    error: ApiError;
    /** True when the sender itself could not be reached. */
    unreachable: boolean;
};

/** One sender read + one lister coin lookup per render. */
export async function loadFailures(): Promise<FailureResult> {
    const { data, error } = await senderClient.diagnostics.get();

    if (error || !data) {
        // SAFETY: the sender client's error union matches the UI's ApiError shape.
        const failure = error as ApiError;

        return {
            rows: [],
            exchangeErrors: [],
            error: failure,
            unreachable: true,
        };
    }

    const cmcIds = [...new Set(data.failures.map((item) => item.cmcId))];

    const coins =
        cmcIds.length > 0
            ? await lister.cryptocurrency["by-cmc-ids"].get({
                  query: { cmcIds },
              })
            : { data: [], error: undefined };

    const coinByCmcId = new Map(
        (coins.data ?? []).map((coin) => [coin.cmcId, coin]),
    );

    const rows: FailureRow[] = data.failures.map((failure) => ({
        ...failure,
        coin: coinByCmcId.get(failure.cmcId),
    }));

    return {
        rows,
        exchangeErrors: data.exchangeErrors,
        error: null,
        unreachable: false,
    };
}

function timeAgo(date: Date) {
    const seconds = Math.round((date.getTime() - Date.now()) / 1000);

    if (Math.abs(seconds) < 60) return "just now";

    const minutes = Math.round(seconds / 60);

    if (Math.abs(minutes) < 60) return `${Math.abs(minutes)}m ago`;

    return `${Math.abs(Math.round(minutes / 60))}h ago`;
}

const When = ({ at }: { at: string }) => {
    const date = new Date(at);

    return (
        <time
            class="whitespace-nowrap text-xs text-base-content/60"
            datetime={at}
            title={date.toLocaleString()}
            safe
        >
            {timeAgo(date)}
        </time>
    );
};

export const FailureFilterBar = ({
    filter,
    exchanges,
}: {
    filter: FailureFilter;
    exchanges: string[];
}) => (
    <form
        id={FORM}
        hx-get="/analytics/failures/list"
        hx-target={`#${RESULTS}`}
        hx-swap="outerMorph"
        hx-trigger="submit, input delay:300ms"
        hx-sync="this:replace"
        hx-indicator={INDICATOR}
        class="relative flex flex-col gap-3"
    >
        <span
            id="failure-indicator"
            class="htmx-indicator loading loading-spinner loading-xs absolute -right-2 -top-2"
        ></span>

        <div class="flex flex-wrap items-center gap-2">
            <label class="input min-w-0 w-full sm:w-72">
                <span class="sr-only">Search coins, symbols and errors</span>
                <SearchIcon />
                <input
                    type="search"
                    name="search"
                    value={filter.search}
                    placeholder="Search"
                    autocomplete="off"
                />
            </label>

            <label class="select w-full sm:w-48">
                <span class="sr-only">Exchange</span>
                <select name="exchange">
                    <option value="" selected={!filter.exchange}>
                        All exchanges
                    </option>
                    {exchanges.map((slug) => (
                        <option
                            value={slug}
                            selected={filter.exchange === slug}
                            safe
                        >
                            {slug}
                        </option>
                    ))}
                </select>
            </label>

            <button
                type="button"
                class="btn btn-ghost btn-sm sm:ml-auto"
                hx-get="/analytics/failures/list"
                hx-include={`#${FORM}`}
                hx-target={`#${RESULTS}`}
                hx-swap="outerMorph"
                hx-indicator={INDICATOR}
            >
                Refresh
            </button>
        </div>
    </form>
);

function filterRows(
    rows: FailureRow[],
    exchangeErrors: ExchangeError[],
    filter: FailureFilter,
) {
    const search = filter.search.toLowerCase();

    const failures = rows.filter((row) => {
        if (filter.exchange && row.exchangeSlug !== filter.exchange)
            return false;

        if (search === "") return true;

        return [
            row.coin?.name ?? "",
            row.coin?.symbol ?? "",
            row.symbol,
            row.exchangeSlug,
            row.message,
        ]
            .join(" ")
            .toLowerCase()
            .includes(search);
    });

    const errors = exchangeErrors.filter((row) => {
        if (filter.exchange && row.exchangeSlug !== filter.exchange)
            return false;

        if (search === "") return true;

        return [row.exchangeSlug, row.message]
            .join(" ")
            .toLowerCase()
            .includes(search);
    });

    return { failures, errors };
}

export const FailureResults = ({
    filter,
    result,
}: {
    filter: FailureFilter;
    result: FailureResult;
}) => {
    if (result.unreachable) {
        const message = apiErrorMessage(result.error);

        return (
            <div id={RESULTS} class="flex flex-col gap-2">
                <div class="alert alert-error" role="alert">
                    <span>Unable to read diagnostics from the sender.</span>
                    {message ? <span safe>{message}</span> : null}
                </div>
            </div>
        );
    }

    const { failures, errors } = filterRows(
        result.rows,
        result.exchangeErrors,
        filter,
    );

    const total = failures.length;
    const pages = Math.max(1, Math.ceil(total / filter.limit));
    const page = Math.min(filter.page, pages);
    const offset = (page - 1) * filter.limit;
    const pageRows = failures.slice(offset, offset + filter.limit);

    const filtered = filter.search !== "" || filter.exchange !== undefined;

    return (
        <div id={RESULTS} class="flex flex-col gap-4">
            <input
                type="hidden"
                form={FORM}
                name="limit"
                value={filter.limit.toString()}
            />

            <div class="overflow-x-auto w-full">
                <table class="table w-full table-pin-rows [&_td]:px-2 [&_th]:px-2 sm:[&_td]:px-3 sm:[&_th]:px-3">
                    <caption class="sr-only">
                        Subscriptions the exchange refused or timed out on, with
                        the exchange's own error message
                    </caption>
                    <thead>
                        <tr>
                            <th scope="col">Coin</th>
                            <th scope="col" class="hidden sm:table-cell">
                                Exchange
                            </th>
                            <th scope="col" class="hidden md:table-cell">
                                Symbol
                            </th>
                            <th scope="col">Error</th>
                            <th
                                scope="col"
                                class="hidden text-right md:table-cell"
                            >
                                Count
                            </th>
                            <th
                                scope="col"
                                class="hidden text-right md:table-cell"
                            >
                                Last seen
                            </th>
                        </tr>
                    </thead>
                    <tbody>
                        {pageRows.length > 0 ? (
                            pageRows.map((row) => (
                                <tr
                                    id={`failure-${row.exchangeSlug}-${row.cmcId}`}
                                >
                                    <td class="w-full sm:w-auto">
                                        <div class="flex items-center gap-3">
                                            {row.coin ? (
                                                <div class="avatar shrink-0">
                                                    <div class="mask mask-circle size-8">
                                                        {/* decorative: name sits next to it */}
                                                        <img
                                                            src={row.coin.logo}
                                                            alt=""
                                                            loading="lazy"
                                                        />
                                                    </div>
                                                </div>
                                            ) : null}
                                            <div class="min-w-0">
                                                <div class="truncate font-medium">
                                                    {row.coin ? (
                                                        <span safe>
                                                            {row.coin.name}
                                                        </span>
                                                    ) : (
                                                        <span class="text-base-content/60">
                                                            CMC {row.cmcId}
                                                        </span>
                                                    )}
                                                    {row.coin ? (
                                                        <span
                                                            class="ml-1 text-sm font-normal text-base-content/60"
                                                            safe
                                                        >
                                                            {row.coin.symbol}
                                                        </span>
                                                    ) : null}
                                                </div>
                                                <div
                                                    class="truncate text-xs text-error sm:hidden"
                                                    safe
                                                >
                                                    {row.exchangeSlug}
                                                </div>
                                            </div>
                                        </div>
                                    </td>
                                    <td class="hidden whitespace-nowrap sm:table-cell">
                                        <span safe>{row.exchangeSlug}</span>
                                    </td>
                                    <td class="hidden whitespace-nowrap md:table-cell">
                                        <span class="font-mono text-sm" safe>
                                            {row.symbol}
                                        </span>
                                    </td>
                                    <td
                                        class="max-w-xs truncate text-sm text-error"
                                        title={row.message}
                                        safe
                                    >
                                        {row.message}
                                    </td>
                                    <td class="hidden text-right tabular-nums md:table-cell">
                                        {row.count}
                                    </td>
                                    <td class="hidden whitespace-nowrap text-right md:table-cell">
                                        <When at={row.lastAt} />
                                    </td>
                                </tr>
                            ))
                        ) : (
                            <tr>
                                <td colspan="6" class="py-16 text-center">
                                    {filtered ? (
                                        <>
                                            <p class="font-medium">
                                                No matching subscription
                                                failures
                                            </p>
                                            <a
                                                href="/analytics?tab=failures"
                                                class="btn btn-sm mt-4"
                                            >
                                                Clear filters
                                            </a>
                                        </>
                                    ) : (
                                        <>
                                            <p class="font-medium">
                                                No subscription failures
                                            </p>
                                            <p class="mx-auto mt-1 max-w-prose text-sm opacity-60">
                                                Failures appear here while the
                                                sender runs, and disappear when
                                                a subscription succeeds or its
                                                market is no longer wanted.
                                            </p>
                                        </>
                                    )}
                                </td>
                            </tr>
                        )}
                    </tbody>
                </table>
            </div>

            {total > 0 ? (
                <div class="flex flex-wrap items-center justify-between gap-3">
                    <div class="flex items-center gap-3 text-sm text-base-content/70">
                        <span>
                            <span class="tabular-nums">{offset + 1}</span>–
                            <span class="tabular-nums">
                                {Math.min(offset + pageRows.length, total)}
                            </span>{" "}
                            of <span class="tabular-nums">{total}</span>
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
                    {pages > 1 ? (
                        <div class="join">
                            <PageButton
                                form={FORM}
                                page={page - 1}
                                disabled={page <= 1}
                            >
                                Previous
                            </PageButton>
                            <button
                                type="button"
                                disabled
                                class="join-item btn btn-sm sm:btn-md"
                            >
                                {`${page} / ${pages}`}
                            </button>
                            <PageButton
                                form={FORM}
                                page={page + 1}
                                disabled={page >= pages}
                            >
                                Next
                            </PageButton>
                        </div>
                    ) : null}
                </div>
            ) : null}

            {errors.length > 0 ? (
                <div class="flex flex-col gap-2">
                    <h2 class="text-sm font-semibold uppercase tracking-wide text-base-content/60">
                        Exchange errors
                    </h2>
                    <div class="overflow-x-auto w-full">
                        <table class="table table-sm w-full">
                            <thead>
                                <tr>
                                    <th scope="col">Exchange</th>
                                    <th scope="col">Error</th>
                                    <th scope="col" class="text-right">
                                        Count
                                    </th>
                                    <th scope="col" class="text-right">
                                        Last seen
                                    </th>
                                </tr>
                            </thead>
                            <tbody>
                                {errors.map((row) => (
                                    <tr>
                                        <td class="whitespace-nowrap" safe>
                                            {row.exchangeSlug}
                                        </td>
                                        <td
                                            class="max-w-md truncate text-sm text-error"
                                            title={row.message}
                                            safe
                                        >
                                            {row.message}
                                        </td>
                                        <td class="text-right tabular-nums">
                                            {row.count}
                                        </td>
                                        <td class="whitespace-nowrap text-right">
                                            <When at={row.lastAt} />
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                </div>
            ) : null}
        </div>
    );
};

export const AnalyticsFailuresPanel = async ({
    filter,
}: {
    filter: FailureFilter;
}) => {
    const result = await loadFailures();

    const exchanges = [
        ...new Set([
            ...result.rows.map((row) => row.exchangeSlug),
            ...result.exchangeErrors.map((row) => row.exchangeSlug),
        ]),
    ].sort();

    return (
        <section id="failure-list" class="w-full">
            <div class="card w-full bg-base-100 shadow-sm">
                <div class="card-body gap-4 p-3 sm:p-6">
                    <FailureFilterBar filter={filter} exchanges={exchanges} />
                    <FailureResults filter={filter} result={result} />
                </div>
            </div>
        </section>
    );
};
