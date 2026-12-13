import { CryptocurrencySearchByOptions } from "@arbitrator/lister/constants";
import type { ListCryptocurrencyInput } from "@arbitrator/lister/types";

/** Elysia fills every pagination default before the handler runs. */
type Resolved<T> = { [K in keyof T]-?: NonNullable<T[K]> };

import { lister } from "@arbitrator/sdk";

import { apiErrorMessage, fieldLabel } from "../../utils";
import { AddCoinModal } from "../components/AddCoinModal";
import { CoinTableRow } from "../components/CoinTableRow";
import { CryptocurrencyEditModal } from "../components/CryptocurrencyEditModal";
import { PlusIcon, SearchIcon } from "../components/icons";
import { PageButton } from "../components/PageButton";
import { SortableHeader } from "../components/SortableHeader";

const LIMIT_OPTIONS = [10, 20, 50, 100];

/**
 * The filter bar is static chrome: a list request never re-renders it, so the
 * search input keeps its focus and caret. It submits itself into
 * `#coin-list-results`.
 */
const CoinFilter = (props: Resolved<ListCryptocurrencyInput>) => {
    const active = CryptocurrencySearchByOptions.find(
        (option) => option === props.searchBy,
    );

    return (
        <form
            id="coin-filter"
            hx-get="/coins/list"
            hx-target="#coin-list-results"
            /* Only the results are swapped, so the form stays untouched. */
            hx-swap="outerMorph"
            /* submit handles the pagination buttons; `input` covers both the text
         field and the <select>s. */
            hx-trigger="submit, input delay:300ms, coin-deleted from:body"
            /* abort the in-flight request when a newer one starts */
            hx-sync="this:replace"
            hx-indicator="#coin-list-indicator"
            class="relative flex flex-wrap items-center gap-3"
        >
            <span
                id="coin-list-indicator"
                class="htmx-indicator loading loading-spinner loading-xs absolute -right-2 -top-2"
            ></span>

            <div class="join min-w-0 w-full sm:w-auto sm:flex-1">
                <label class="input join-item min-w-0 flex-1">
                    <span class="sr-only">Search coins</span>
                    <SearchIcon />
                    <input
                        type="search"
                        name="search"
                        value={props.search}
                        placeholder="Search"
                        autocomplete="off"
                    />
                </label>
                <label class="select join-item w-24 shrink-0 sm:w-36">
                    <span class="sr-only">Search by</span>
                    <select name="searchBy">
                        {CryptocurrencySearchByOptions.map((option) => (
                            <option value={option} selected={active === option}>
                                {fieldLabel(option)}
                            </option>
                        ))}
                    </select>
                </label>
            </div>

            <label class="select w-24 shrink-0">
                <span class="sr-only">Rows per page</span>
                <select name="limit">
                    {LIMIT_OPTIONS.map((option) => (
                        <option
                            value={option.toString()}
                            selected={props.limit === option}
                        >
                            {option} rows
                        </option>
                    ))}
                </select>
            </label>

            {/* type=button so it never submits the filter form */}
            <button
                type="button"
                class="btn btn-primary ml-auto"
                onclick="add_coin_modal.showModal()"
            >
                <PlusIcon /> Add coin
            </button>
        </form>
    );
};

/**
 * The results are the only swap unit. `GET /coins/list` returns exactly this
 * `<div id="coin-list-results">`, so the table and the pagination can never
 * drift apart.
 *
 * The hidden sort inputs live here rather than in the static filter form, so
 * they are refreshed whenever the results are. The native `form` attribute
 * keeps them associated with `#coin-filter`, so search and pagination still
 * carry the sort.
 */
export const CoinResults = async (props: Resolved<ListCryptocurrencyInput>) => {
    const { data, error } = await lister.cryptocurrency.get({ query: props });

    if (error || !data) {
        const message = apiErrorMessage(error);

        return (
            <div id="coin-list-results" class="flex flex-col gap-2">
                <div class="alert alert-error" role="alert">
                    <span>Unable to load cryptocurrencies.</span>
                    {message ? <span safe>{message}</span> : null}
                </div>
            </div>
        );
    }

    const hasCoins = data.data.length > 0;

    return (
        <div id="coin-list-results" class="flex flex-col gap-2">
            <input
                type="hidden"
                form="coin-filter"
                name="orderBy"
                value={props.orderBy}
            />
            <input
                type="hidden"
                form="coin-filter"
                name="order"
                value={props.order}
            />

            <div class="overflow-x-auto w-full">
                <table class="table w-full table-pin-rows table-pin-cols [&_td]:px-2 [&_th]:px-2 sm:[&_td]:px-4 sm:[&_th]:px-4">
                    <thead>
                        <tr>
                            <SortableHeader
                                form="coin-filter"
                                url="/coins/list"
                                target="#coin-list-results"
                                indicator="#coin-list-indicator"
                                field="name"
                                name="Name"
                                orderBy={props.orderBy}
                                order={props.order}
                                class="whitespace-normal"
                            >
                                Name
                            </SortableHeader>
                            <SortableHeader
                                form="coin-filter"
                                url="/coins/list"
                                target="#coin-list-results"
                                indicator="#coin-list-indicator"
                                field="symbol"
                                name="Symbol"
                                orderBy={props.orderBy}
                                order={props.order}
                                class="hidden w-20 sm:table-cell"
                            >
                                Symbol
                            </SortableHeader>
                            <SortableHeader
                                form="coin-filter"
                                url="/coins/list"
                                target="#coin-list-results"
                                indicator="#coin-list-indicator"
                                field="cmcId"
                                name="CMC ID"
                                orderBy={props.orderBy}
                                order={props.order}
                                class="hidden w-24 sm:table-cell"
                            >
                                CMC ID
                            </SortableHeader>
                            <SortableHeader
                                form="coin-filter"
                                url="/coins/list"
                                target="#coin-list-results"
                                indicator="#coin-list-indicator"
                                field="createdAt"
                                name="Created At"
                                orderBy={props.orderBy}
                                order={props.order}
                                class="hidden lg:table-cell"
                            >
                                Created
                            </SortableHeader>
                            <SortableHeader
                                form="coin-filter"
                                url="/coins/list"
                                target="#coin-list-results"
                                indicator="#coin-list-indicator"
                                field="updatedAt"
                                name="Updated At"
                                orderBy={props.orderBy}
                                order={props.order}
                                class="hidden lg:table-cell"
                            >
                                Updated
                            </SortableHeader>
                            <th class="w-32 text-right sm:w-56">Actions</th>
                        </tr>
                    </thead>
                    <tbody id="coin-table-body">
                        {hasCoins ? (
                            data.data.map((coin) => <CoinTableRow {...coin} />)
                        ) : (
                            <tr id="coin-table-empty">
                                <td colspan="6" class="py-16 text-center">
                                    <p class="font-medium">
                                        {props.search
                                            ? "No matching coins"
                                            : "No coins yet"}
                                    </p>
                                    {props.search ? (
                                        <button
                                            type="button"
                                            class="btn btn-sm mt-4"
                                            hx-get="/coins/list"
                                            hx-include="#coin-filter"
                                            hx-vals='{"search":""}'
                                            hx-target="#coin-list-results"
                                            hx-swap="outerMorph"
                                            hx-on:click="document.querySelector('#coin-filter [name=search]').value=''"
                                        >
                                            Clear search
                                        </button>
                                    ) : (
                                        <button
                                            type="button"
                                            class="btn btn-primary mt-4"
                                            onclick="add_coin_modal.showModal()"
                                        >
                                            <PlusIcon /> Add coin
                                        </button>
                                    )}
                                </td>
                            </tr>
                        )}
                    </tbody>
                </table>
            </div>

            {hasCoins ? (
                <div class="flex flex-wrap items-center justify-between gap-4">
                    <p class="text-sm opacity-70">
                        Showing{" "}
                        <span class="tabular-nums" safe>
                            {data.meta.from}
                        </span>{" "}
                        to{" "}
                        <span class="tabular-nums" safe>
                            {data.meta.to}
                        </span>{" "}
                        of{" "}
                        <span class="tabular-nums" safe>
                            {data.meta.items}
                        </span>{" "}
                        coins
                    </p>
                    <div class="join">
                        <PageButton
                            form="coin-filter"
                            page={1}
                            edge
                            disabled={data.meta.page === 1}
                        >
                            First
                        </PageButton>
                        <PageButton
                            form="coin-filter"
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
                            Page{" "}
                            <span class="tabular-nums" safe>
                                {data.meta.page}
                            </span>
                        </button>
                        <PageButton
                            form="coin-filter"
                            page={data.meta.page + 1}
                            disabled={!data.meta.hasNextPage}
                        >
                            Next
                        </PageButton>
                        <PageButton
                            form="coin-filter"
                            page={data.meta.pages}
                            edge
                            disabled={
                                data.meta.page === data.meta.pages ||
                                data.meta.items === 0
                            }
                        >
                            Last
                        </PageButton>
                    </div>
                </div>
            ) : null}
        </div>
    );
};

/**
 * The full list card: static filter bar plus swappable results.
 */
export const CoinList = (props: Resolved<ListCryptocurrencyInput>) => (
    <section id="coin-list" class="w-full">
        <div class="card w-full bg-base-100 shadow-sm">
            <div class="card-body gap-5 p-3 sm:p-6">
                <CoinFilter {...props} />
                <CoinResults {...props} />
            </div>
        </div>
    </section>
);

/**
 * The full page. Modals live here, outside the swap unit, so refreshing the
 * list never destroys an open dialog.
 */
export const CoinPage = async (props: Resolved<ListCryptocurrencyInput>) => (
    <div class="flex flex-col gap-6">
        <AddCoinModal />
        <CryptocurrencyEditModal />
        <CoinList {...props} />
    </div>
);
