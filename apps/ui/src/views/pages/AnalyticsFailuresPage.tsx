import type { ExchangeError, SubscriptionFailure } from "@arbitrator/contracts";
import type {
    CryptocurrencySelect,
    ExchangeSelect,
} from "@arbitrator/lister/types";
import { lister } from "@arbitrator/sdk";

import { senderClient } from "../../sender.client";
import {
    apiErrorMessage,
    dateFormatter,
    timeAgo,
    type ApiError,
} from "../../utils";
import { ArrowRightIcon, RefreshIcon } from "../components/icons";
import { LoadError } from "../components/LoadError";
import { Pager } from "../components/Pager";
import { ToolbarSearch } from "../components/PageToolbar";
import { RowsSelect } from "../components/RowsSelect";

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

/** The sender reports slugs; the name and logo come from the catalog. */
type FailureExchange = Pick<ExchangeSelect, "name" | "logo">;

export type FailureRow = SubscriptionFailure & {
    coin?: CryptocurrencySelect;
    exchange?: FailureExchange;
};

export type ExchangeErrorRow = ExchangeError & { exchange?: FailureExchange };

export type FailureResult = {
    rows: FailureRow[];
    exchangeErrors: ExchangeErrorRow[];
    error: ApiError;
    /** True when the sender itself could not be reached. */
    unreachable: boolean;
};

/** One sender read, then the coins and exchanges it names from the lister. */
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

    const [coins, exchanges] = await Promise.all([
        cmcIds.length > 0
            ? lister.cryptocurrency["by-cmc-ids"].get({ query: { cmcIds } })
            : { data: [], error: undefined },
        lister.exchange.get({
            query: { limit: -1, orderBy: "name", order: "asc" },
        }),
    ]);

    const exchangeBySlug = new Map(
        (exchanges.data?.data ?? []).map((row) => [row.slug, row]),
    );

    const coinByCmcId = new Map(
        (coins.data ?? []).map((coin) => [coin.cmcId, coin]),
    );

    const rows: FailureRow[] = data.failures.map((failure) => ({
        ...failure,
        coin: coinByCmcId.get(failure.cmcId),
        exchange: exchangeBySlug.get(failure.exchangeSlug),
    }));

    return {
        rows,
        exchangeErrors: data.exchangeErrors.map((row) => ({
            ...row,
            exchange: exchangeBySlug.get(row.exchangeSlug),
        })),
        error: null,
        unreachable: false,
    };
}

const When = ({ at }: { at: string }) => {
    const date = new Date(at);

    return (
        <time
            class="whitespace-nowrap"
            datetime={at}
            title={dateFormatter.format(date)}
            safe
        >
            {timeAgo(date)}
        </time>
    );
};

const ExchangeName = ({ row }: { row: FailureRow | ExchangeErrorRow }) => (
    <div class="flex items-center gap-2">
        {row.exchange ? (
            <div class="avatar shrink-0">
                <div class="mask mask-circle size-6">
                    {/* decorative: the exchange name sits next to it */}
                    <img src={row.exchange.logo} alt="" loading="lazy" />
                </div>
            </div>
        ) : null}
        <span safe>{row.exchange?.name ?? row.exchangeSlug}</span>
    </div>
);

export const FailureFilterBar = ({
    filter,
    exchanges,
}: {
    filter: FailureFilter;
    exchanges: Array<{ slug: string; name: string }>;
}) => (
    <form
        id={FORM}
        hx-get="/analytics/failures/list"
        hx-target={`#${RESULTS}`}
        hx-swap="outerMorph"
        hx-trigger="submit, input delay:300ms"
        hx-sync="this:replace"
        hx-indicator={INDICATOR}
        class="flex min-w-0 flex-1 basis-full items-center gap-2 @min-[54rem]:basis-0"
    >
        <ToolbarSearch
            label="Search coins, symbols and errors"
            value={filter.search}
            indicatorId="failure-indicator"
            class="max-w-md"
        />

        <label class="select select-sm w-30 shrink-0 sm:w-36">
            <span class="sr-only">Exchange</span>
            <select name="exchange">
                <option value="" selected={!filter.exchange}>
                    All exchanges
                </option>
                {exchanges.map(({ slug, name }) => (
                    <option
                        value={slug}
                        selected={filter.exchange === slug}
                        safe
                    >
                        {name}
                    </option>
                ))}
            </select>
        </label>

        <button
            type="button"
            class="btn btn-ghost btn-sm ml-auto max-sm:btn-square"
            hx-get="/analytics/failures/list"
            hx-include={`#${FORM}`}
            hx-target={`#${RESULTS}`}
            hx-swap="outerMorph"
            hx-indicator={INDICATOR}
            aria-label="Refresh failures"
        >
            <RefreshIcon /> <span class="max-sm:hidden">Refresh</span>
        </button>
    </form>
);

function filterRows(
    rows: FailureRow[],
    exchangeErrors: ExchangeErrorRow[],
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
            row.exchange?.name ?? "",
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

        return [row.exchange?.name ?? "", row.exchangeSlug, row.message]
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
                <LoadError
                    title="Unable to read diagnostics from the sender."
                    message={message}
                    url={failuresURL("/analytics/failures/list", filter)}
                    target={`#${RESULTS}`}
                    indicator={INDICATOR}
                />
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
                            <th scope="col" class="hidden sm:table-cell">
                                Error
                            </th>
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
                            <th scope="col" class="w-12">
                                <span class="sr-only">Actions</span>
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
                                                <div class="font-medium wrap-anywhere sm:wrap-break-word">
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
                                                <div class="text-xs text-base-content/60 sm:hidden">
                                                    <span safe>
                                                        {row.exchange?.name ??
                                                            row.exchangeSlug}
                                                    </span>
                                                    {" · "}
                                                    <When at={row.lastAt} />
                                                </div>
                                                <p
                                                    class="mt-1 text-xs text-base-content/80 wrap-anywhere sm:hidden"
                                                    safe
                                                >
                                                    {row.message}
                                                </p>
                                            </div>
                                        </div>
                                    </td>
                                    <td class="hidden whitespace-nowrap sm:table-cell">
                                        <ExchangeName row={row} />
                                    </td>
                                    <td class="hidden whitespace-nowrap md:table-cell">
                                        <span class="font-mono text-sm" safe>
                                            {row.symbol}
                                        </span>
                                    </td>
                                    <td
                                        class="hidden min-w-56 text-sm text-base-content/80 wrap-anywhere sm:table-cell"
                                        safe
                                    >
                                        {row.message}
                                    </td>
                                    <td class="hidden text-right tabular-nums md:table-cell">
                                        {row.count}
                                    </td>
                                    <td class="hidden whitespace-nowrap text-right text-sm text-base-content/70 md:table-cell">
                                        <When at={row.lastAt} />
                                    </td>
                                    <td class="text-right">
                                        {row.coin ? (
                                            <button
                                                type="button"
                                                class="btn btn-ghost btn-square btn-sm"
                                                aria-label={`Manage assignments for ${row.coin.name}`}
                                                title={`Manage ${row.coin.name}`}
                                                data-open-dialog="coin_assignment_dialog"
                                                hx-get={`/coins/${row.coin.id}/assignment-modal`}
                                                hx-target="#coin_assignment_dialog_content"
                                                hx-swap="innerHTML"
                                            >
                                                <ArrowRightIcon />
                                            </button>
                                        ) : null}
                                    </td>
                                </tr>
                            ))
                        ) : (
                            <tr>
                                <td colspan="7" class="py-16 text-center">
                                    {filtered ? (
                                        <>
                                            <p class="font-medium">
                                                No matching subscription
                                                failures
                                            </p>
                                            <a
                                                href="/analytics?tab=failures"
                                                class="btn btn-outline btn-sm mt-4 border-base-content/20"
                                            >
                                                Clear filters
                                            </a>
                                        </>
                                    ) : (
                                        <>
                                            <p class="font-medium">
                                                No subscription failures
                                            </p>
                                            <p class="mx-auto mt-1 max-w-prose text-sm text-base-content/70">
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
                <div class="flex flex-wrap items-center justify-between gap-3 px-2 pb-1 sm:px-3">
                    <div class="flex items-center gap-3 text-sm text-base-content/70">
                        <span>
                            <span class="tabular-nums">{offset + 1}</span>–
                            <span class="tabular-nums">
                                {Math.min(offset + pageRows.length, total)}
                            </span>{" "}
                            of <span class="tabular-nums">{total}</span>
                        </span>
                        <RowsSelect
                            form={FORM}
                            options={LIMIT_OPTIONS}
                            limit={filter.limit}
                        />
                    </div>
                    {pages > 1 ? (
                        <Pager form={FORM} page={page} pages={pages} />
                    ) : null}
                </div>
            ) : null}

            {errors.length > 0 ? (
                <div class="flex flex-col gap-2">
                    <h2 class="px-2 text-base font-semibold sm:px-3">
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
                                        <td class="whitespace-nowrap">
                                            <ExchangeName row={row} />
                                        </td>
                                        <td
                                            class="min-w-40 text-sm text-base-content/80 wrap-anywhere"
                                            safe
                                        >
                                            {row.message}
                                        </td>
                                        <td class="text-right tabular-nums">
                                            {row.count}
                                        </td>
                                        <td class="whitespace-nowrap text-right text-sm text-base-content/70">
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

/** Exchanges that currently report a failure, for the filter options. */
export const failingExchanges = (result: FailureResult) =>
    [
        ...new Map(
            [...result.rows, ...result.exchangeErrors].map((row) => [
                row.exchangeSlug,
                row.exchange?.name ?? row.exchangeSlug,
            ]),
        ),
    ]
        .map(([slug, name]) => ({ slug, name }))
        .sort((left, right) => left.name.localeCompare(right.name));

export const AnalyticsFailuresPanel = ({
    filter,
    result,
}: {
    filter: FailureFilter;
    result: FailureResult;
}) => (
    <section id="failure-list" class="w-full">
        <div class="card w-full bg-base-100 shadow-sm">
            <div class="card-body p-3">
                <FailureResults filter={filter} result={result} />
            </div>
        </div>
    </section>
);
