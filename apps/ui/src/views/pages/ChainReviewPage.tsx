import { ChainReviewOrderByOptions } from "@arbitrator/lister/constants";
import type {
    ChainAlias,
    ChainReviewList,
    ChainReviewOrderBy,
} from "@arbitrator/lister/types";
import { lister } from "@arbitrator/sdk";

import { apiErrorMessage, type ApiError } from "../../utils";
import { AssignmentDialog } from "../components/AssignmentDialog";
import { ChainAliasList } from "../components/ChainAliasList";
import { ChainReviewRow } from "../components/ChainReviewRow";
import { SearchIcon } from "../components/icons";
import { PageButton } from "../components/PageButton";
import { SortableHeader } from "../components/SortableHeader";

const LIMIT_OPTIONS = [10, 20, 50, 100];

/** The resolved chain review query: every field the UI round-trips. */
export type ChainReviewFilter = {
    page: number;
    limit: number;
    search: string;
    exchangeId?: number;
    orderBy: ChainReviewOrderBy;
    order: "asc" | "desc";
};

/** What the browser sends: strings, and an empty select for "All". */
export type ChainReviewFilterInput = {
    page?: string | number;
    limit?: string | number;
    search?: string;
    exchangeId?: string | number;
    orderBy?: string;
    order?: string;
};

function positiveInteger(value: string | number | undefined) {
    const number = Number(value);

    return Number.isInteger(number) && number > 0 ? number : undefined;
}

/** Lenient parse: unknown sort keys and limits fall back to the defaults. */
export function parseChainReviewFilter(
    input: ChainReviewFilterInput,
): ChainReviewFilter {
    const limit = positiveInteger(input.limit);

    const orderBy = ChainReviewOrderByOptions.find(
        (key) => key === input.orderBy,
    );

    return {
        page: positiveInteger(input.page) ?? 1,
        limit: limit && LIMIT_OPTIONS.includes(limit) ? limit : 20,
        search: input.search?.trim() ?? "",
        exchangeId: positiveInteger(input.exchangeId),
        orderBy: orderBy ?? "links",
        order: input.order === "asc" ? "asc" : "desc",
    };
}

export function chainReviewURL(path: string, filter: ChainReviewFilter) {
    const params = new URLSearchParams();
    params.set("page", String(filter.page));
    params.set("limit", String(filter.limit));
    params.set("search", filter.search);
    params.set(
        "exchangeId",
        filter.exchangeId ? String(filter.exchangeId) : "",
    );
    params.set("orderBy", filter.orderBy);
    params.set("order", filter.order);

    return `${path}?${params.toString()}`;
}

const FORM = "chain-review-filter";
const RESULTS = "chain-review-results";
const INDICATOR = "#chain-review-indicator";

type ChainReviewResult = {
    data: ChainReviewList | null;
    error: ApiError;
};

export async function loadChainReviews(
    filter: ChainReviewFilter,
): Promise<ChainReviewResult> {
    const { data, error } = await lister.analytics["chain-review"].get({
        query: {
            page: filter.page,
            limit: filter.limit,
            search: filter.search,
            orderBy: filter.orderBy,
            order: filter.order,
            exchangeId: filter.exchangeId || undefined,
        },
    });

    return { data: data ?? null, error };
}

export async function loadChainAliases(): Promise<{
    aliases: ChainAlias[];
    error: boolean;
}> {
    const { data, error } = await lister["chain-alias"].get({ query: {} });

    return { aliases: data ?? [], error: Boolean(error) || !data };
}

/** Pending count in the section heading; refreshed with every list swap. */
export const PendingCount = ({ count }: { count?: number }) => (
    <span
        id="chain-review-pending-count"
        class="badge badge-warning badge-sm tabular-nums"
        safe
    >
        {count ?? ""}
    </span>
);

/**
 * Static filter bar: a list request never re-renders it, so the search keeps
 * its caret. The list also refreshes itself after an assign or keep.
 */
const ChainReviewFilterBar = async ({
    filter,
}: {
    filter: ChainReviewFilter;
}) => {
    const exchanges = await lister.exchange.get({
        query: { limit: -1, orderBy: "name", order: "asc" },
    });

    return (
        <form
            id={FORM}
            hx-get="/chain-review/list"
            hx-target={`#${RESULTS}`}
            hx-swap="outerMorph"
            hx-trigger="submit, input delay:300ms, chain-reviewed from:body"
            hx-sync="this:replace"
            hx-indicator={INDICATOR}
            class="relative flex flex-wrap items-center gap-2"
        >
            <span
                id="chain-review-indicator"
                class="htmx-indicator loading loading-spinner loading-xs absolute -right-2 -top-2"
            ></span>

            <label class="input min-w-0 w-full sm:w-auto sm:flex-1">
                <span class="sr-only">Search chains and exchange names</span>
                <SearchIcon />
                <input
                    type="search"
                    name="search"
                    value={filter.search}
                    placeholder="Search"
                    autocomplete="off"
                />
            </label>

            <label class="select w-full sm:w-44">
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
        </form>
    );
};

/**
 * The swap unit: `GET /chain-review/list` returns exactly this element. The
 * hidden sort and limit inputs live here (see UI_GUIDE "Sorting").
 */
export const ChainReviewResults = ({
    filter,
    result,
}: {
    filter: ChainReviewFilter;
    result: ChainReviewResult;
}) => {
    const { data, error } = result;

    if (error || !data) {
        const message = apiErrorMessage(error);

        return (
            <div id={RESULTS} class="flex flex-col gap-2">
                <div class="alert alert-error" role="alert">
                    <span>Unable to load the chain review.</span>
                    {message ? <span safe>{message}</span> : null}
                </div>
            </div>
        );
    }

    const hasRows = data.data.length > 0;
    const filtered = filter.search !== "" || filter.exchangeId !== undefined;

    const header = {
        form: FORM,
        url: "/chain-review/list",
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
                                field="code"
                                name="Chain"
                            >
                                Chain
                            </SortableHeader>
                            <th class="hidden sm:table-cell">
                                Exchange and its name
                            </th>
                            <SortableHeader
                                {...header}
                                field="coins"
                                name="Coins"
                                class="hidden md:table-cell"
                            >
                                Coins
                            </SortableHeader>
                            <th class="hidden lg:table-cell">Suggestion</th>
                            <th>
                                <span class="sr-only">Actions</span>
                            </th>
                        </tr>
                    </thead>
                    <tbody id="chain-review-table-body">
                        {hasRows ? (
                            data.data.map((row) => <ChainReviewRow {...row} />)
                        ) : (
                            <tr id="chain-review-table-empty">
                                <td colspan="5" class="py-16 text-center">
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
                                                No matching chains to review
                                            </p>
                                            <a
                                                href="/chain-review"
                                                class="btn btn-sm mt-4"
                                            >
                                                Clear filters
                                            </a>
                                        </>
                                    ) : (
                                        <>
                                            <p class="font-medium">
                                                Every chain is reviewed
                                            </p>
                                            <p class="mt-1 text-sm text-base-content/70">
                                                New exchange names show up here
                                                after the next sync.
                                            </p>
                                        </>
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

export const ChainReviewPage = async (filter: ChainReviewFilter) => {
    const [result, saved] = await Promise.all([
        loadChainReviews(filter),
        loadChainAliases(),
    ]);

    return (
        <div class="flex w-full flex-col gap-4 sm:gap-6">
            <section
                id="chain-review-list"
                aria-labelledby="chain-review-heading"
                class="card w-full bg-base-100 shadow-sm"
            >
                <div class="card-body gap-4 p-3 sm:p-6">
                    <div>
                        <h2
                            id="chain-review-heading"
                            class="flex items-center gap-2 text-base font-semibold"
                        >
                            Needs review{" "}
                            <PendingCount count={result.data?.meta.items} />
                        </h2>
                        <p class="mt-1 text-sm text-base-content/70">
                            Chain names the sync could not match. Assign one to
                            a known chain when it is just an exchange's spelling
                            (Bybit's ARBI is ARB), or keep it when it is a
                            network of its own. Either way it is not asked
                            again.
                        </p>
                    </div>
                    <ChainReviewFilterBar filter={filter} />
                    <ChainReviewResults filter={filter} result={result} />
                </div>
            </section>

            <section
                aria-labelledby="chain-alias-heading"
                class="card w-full bg-base-100 shadow-sm"
            >
                <div class="card-body gap-4 p-3 sm:p-6">
                    <div>
                        <h2
                            id="chain-alias-heading"
                            class="text-base font-semibold"
                        >
                            Saved names
                        </h2>
                        <p class="mt-1 text-sm text-base-content/70">
                            Every sync imports these names as the chain they
                            were assigned to.
                        </p>
                    </div>
                    <ChainAliasList
                        aliases={saved.aliases}
                        error={saved.error}
                    />
                </div>
            </section>

            {/* Outside every swap unit, so a list refresh never closes it. */}
            <AssignmentDialog
                id="chain-assign-dialog"
                contentId="chain-assign-content"
                title="Assign chain"
                context="Map an exchange's name to a known chain"
            />
        </div>
    );
};
