import type {
    ChainLinkWithChain,
    CryptocurrencySelect,
    MarketWithRelations,
} from "@arbitrator/lister/types";

import { ExchangeSymbolInput } from "./AssignmentFields";
import { Combobox } from "./Combobox";
import { ExchangeAssignmentCard } from "./ExchangeAssignmentCard";
import { PlusIcon, SearchIcon, XIcon } from "./icons";

export type AssignmentMarketCard = {
    market: MarketWithRelations;
    links: ChainLinkWithChain[];
};

/** Shared daisyUI modal shell; content is loaded per coin. */
export const CoinAssignmentDialog = () => (
    <dialog
        id="coin_assignment_dialog"
        class="modal modal-middle p-2 sm:p-4"
        aria-label="Exchange assignments"
    >
        <div class="modal-box flex max-h-[92dvh] w-full max-w-6xl flex-col overflow-hidden p-0 shadow-2xl">
            <div
                id="coin_assignment_dialog_content"
                class="min-h-0 overflow-y-auto overscroll-contain"
                data-dialog-content
            ></div>
            <template data-dialog-loading>
                <p
                    class="flex min-h-40 items-center justify-center gap-3 text-sm"
                    role="status"
                >
                    <span class="loading loading-spinner loading-sm"></span>
                    <span data-load-message>Loading assignments…</span>
                </p>
            </template>
        </div>
        <form method="dialog" class="modal-backdrop">
            <button aria-label="Dismiss assignments">close</button>
        </form>
    </dialog>
);

export const CoinAssignmentEmpty = ({ hidden }: { hidden: boolean }) => (
    <div
        id="coin-assignment-empty"
        hidden={hidden}
        class="py-8 text-center text-sm"
    >
        No exchanges assigned
    </div>
);

export const CoinAssignmentModalContent = ({
    coin,
    cards,
}: {
    coin: CryptocurrencySelect;
    cards: AssignmentMarketCard[];
}) => (
    <div id="coin-assignment-view">
        <header class="sticky top-0 z-10 flex flex-wrap items-center gap-3 border-b border-base-300 bg-base-100 px-4 py-3 sm:px-6">
            <img
                src={coin.logo}
                alt=""
                class="size-9 shrink-0 rounded-full object-contain"
            />
            <div class="min-w-0 flex-1">
                <h2 class="break-words text-lg font-semibold">{coin.name}</h2>
                <p class="text-sm text-base-content/70">
                    {coin.symbol.toUpperCase()} · CMC ID {coin.cmcId} · Exchange
                    assignments
                </p>
            </div>
            <span
                id="coin-assignment-indicator"
                class="htmx-indicator loading loading-spinner loading-sm"
                aria-hidden="true"
            ></span>
            <button
                type="button"
                class="btn btn-square btn-ghost min-h-11"
                aria-label="Close assignments"
                onclick="this.closest('dialog').close()"
            >
                <XIcon />
            </button>
        </header>
        <div class="flex flex-col gap-5 p-4 sm:p-6">
            <section
                class="card border border-base-300 bg-base-200/40"
                aria-labelledby="assign-exchange-heading"
            >
                <div class="card-body gap-3 p-3 sm:p-4">
                    <h3
                        id="assign-exchange-heading"
                        class="text-base font-semibold"
                    >
                        Assign an exchange
                    </h3>
                    <div
                        id="assignment-form-error"
                        role="alert"
                        class="empty:hidden text-sm text-error"
                    ></div>
                    <form
                        class="flex flex-wrap items-end gap-3"
                        hx-post={`/coins/${coin.id}/assignments`}
                        hx-target="#coin-assignment-view"
                        hx-swap="outerHTML"
                        hx-indicator="#coin-assignment-indicator"
                        data-hx-disable="find button[type=submit]"
                        hx-vals="js:{ tradeEnabled: this.querySelector('[name=tradeEnabled]').checked }"
                        {...{
                            "hx-status:422":
                                "target:#assignment-form-error swap:innerHTML",
                            "hx-status:5xx": "swap:none",
                        }}
                    >
                        <div class="flex w-full min-w-0 flex-col gap-1 sm:w-64">
                            <span class="text-xs font-medium text-base-content/70">
                                Exchange
                            </span>
                            <Combobox
                                id="assign-exchange-combobox"
                                name="exchangeId"
                                label="Exchange"
                                endpoint={`/coins/${coin.id}/available-exchanges/options`}
                                placeholder="Search exchanges"
                            />
                        </div>
                        <label class="flex w-full min-w-0 flex-col gap-1 sm:w-40">
                            <span class="text-xs font-medium text-base-content/70">
                                Exchange symbol
                            </span>
                            <ExchangeSymbolInput
                                value=""
                                placeholder={coin.symbol.toUpperCase()}
                                ariaLabel={null}
                            />
                        </label>
                        <label class="flex min-h-11 cursor-pointer items-center gap-2 text-sm font-medium">
                            <input
                                type="checkbox"
                                name="tradeEnabled"
                                value="true"
                                checked
                                class="toggle toggle-sm"
                            />
                            <span>Enable trading</span>
                        </label>
                        <button
                            type="submit"
                            class="btn btn-primary min-h-11"
                            data-combobox-submit="true"
                            disabled
                        >
                            <PlusIcon /> Assign exchange
                        </button>
                    </form>
                </div>
            </section>

            <section
                class="flex flex-col gap-3"
                aria-labelledby="assigned-exchanges-heading"
            >
                <div class="flex flex-wrap items-center justify-between gap-3">
                    <h3
                        id="assigned-exchanges-heading"
                        class="text-base font-semibold"
                    >
                        Assigned exchanges{" "}
                        <span
                            id="assignment-count"
                            class="badge badge-ghost badge-sm tabular-nums"
                        >
                            {cards.length}
                        </span>
                    </h3>
                    <label class="input w-full sm:w-64">
                        <span class="sr-only">Find an assigned exchange</span>
                        <SearchIcon />
                        <input
                            type="search"
                            id="assignment-filter"
                            placeholder="Find an assigned exchange"
                            autocomplete="off"
                            data-autofocus="true"
                        />
                    </label>
                </div>
                <div
                    id="coin-assignment-list"
                    class="grid grid-cols-1 gap-4 xl:grid-cols-2"
                >
                    {cards.map((card) => (
                        <ExchangeAssignmentCard
                            coinId={coin.id}
                            market={card.market}
                            links={card.links}
                        />
                    ))}
                </div>
                <CoinAssignmentEmpty hidden={cards.length > 0} />
                <p
                    id="assignment-no-match"
                    hidden
                    class="py-8 text-center text-sm"
                >
                    No matching assignments. Try another exchange name or
                    symbol.
                </p>
            </section>
        </div>
    </div>
);
