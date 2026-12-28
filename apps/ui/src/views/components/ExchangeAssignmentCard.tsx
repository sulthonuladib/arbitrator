import type {
    ChainLinkWithChain,
    MarketWithRelations,
} from "@arbitrator/lister/types";

import { AssignmentToggle } from "./AssignmentToggle";
import { Combobox } from "./Combobox";
import { ArrowRightIcon, TrashIcon } from "./icons";

/** Inline chain row inside an exchange card: no expand/collapse. */
export const ChainLinkRow = ({
    coinId,
    marketId,
    link,
}: {
    coinId: number;
    marketId: number;
    link: ChainLinkWithChain;
}) => (
    <li
        id={`chain-link-${link.id}`}
        class="flex flex-col gap-2 rounded-field bg-base-200/60 px-3 py-2.5 sm:flex-row sm:items-center"
    >
        <div class="min-w-0 flex-1">
            <div class="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                <span class="break-words text-sm font-medium">
                    {link.chain.name}
                </span>
                <span class="font-mono text-xs uppercase text-base-content/70">
                    {link.chain.code}
                </span>
                {link.chain.code.toUpperCase() === "UNMPD" ? (
                    <span class="badge badge-warning badge-xs">Unmapped</span>
                ) : null}
            </div>
        </div>
        <div class="flex flex-wrap items-center gap-3">
            <AssignmentToggle
                label="Deposit"
                name={`Deposits on ${link.chain.name}`}
                enabled={link.depositEnabled}
                url={`/coins/${coinId}/assignments/${marketId}/chains/${link.id}`}
                field="depositEnabled"
                compact
            />
            <AssignmentToggle
                label="Withdraw"
                name={`Withdrawals on ${link.chain.name}`}
                enabled={link.withdrawEnabled}
                url={`/coins/${coinId}/assignments/${marketId}/chains/${link.id}`}
                field="withdrawEnabled"
                compact
            />
            <button
                type="button"
                class="btn btn-ghost btn-xs ml-auto min-h-9 min-w-9"
                aria-label={`Remove ${link.chain.name} assignment`}
                title={`Remove ${link.chain.name}`}
                hx-delete={`/coins/${coinId}/assignments/${marketId}/chains/${link.id}`}
                hx-confirm={`This removes ${link.chain.name} from this exchange assignment. The chain is kept, and its other assignments are unchanged.`}
                data-confirm-title={`Remove ${link.chain.name}?`}
                data-confirm-label="Remove chain"
                hx-target={`#chain-link-${link.id}`}
                hx-swap="delete"
                data-hx-disable="this"
                hx-indicator="#coin-assignment-indicator"
                {...{ "hx-status:5xx": "swap:none" }}
            >
                <TrashIcon />
            </button>
        </div>
    </li>
);

export const MarketChainEmpty = ({
    marketId,
    hidden,
}: {
    marketId: number;
    hidden: boolean;
}) => (
    <div
        id={`market-chains-empty-${marketId}`}
        hidden={hidden}
        class="py-2 text-sm text-base-content/70"
    >
        No chains yet. Link one below.
    </div>
);

/** One exchange assignment card: details, trading, chains inline, add chain. */
export const ExchangeAssignmentCard = ({
    coinId,
    market,
    links,
}: {
    coinId: number;
    market: MarketWithRelations;
    links: ChainLinkWithChain[];
}) => (
    <article
        id={`market-card-${market.id}`}
        class="card h-fit border border-base-300 bg-base-100 shadow-sm"
        data-assignment-name={`${market.exchange.name} ${market.exchangeSymbol}`.toLowerCase()}
    >
        <div class="card-body gap-4 p-4">
            <header class="flex items-center gap-3 pr-3">
                <img
                    src={market.exchange.logo}
                    alt=""
                    loading="lazy"
                    class="size-8 shrink-0 rounded-full object-contain"
                />
                <div class="min-w-0 flex-1">
                    <div class="flex flex-wrap items-center gap-2">
                        <h3 class="break-words font-semibold">
                            {market.exchange.name}
                        </h3>
                        <span class="badge badge-outline badge-sm font-mono uppercase">
                            {market.exchange.baseCurrency}
                        </span>
                    </div>
                    {!market.tradeEnabled ? (
                        <p class="text-xs text-warning">
                            Trading disabled: no routes use this market
                        </p>
                    ) : null}
                </div>
                <AssignmentToggle
                    label="Trading"
                    name={`Trading on ${market.exchange.name}`}
                    enabled={market.tradeEnabled}
                    url={`/coins/${coinId}/assignments/${market.id}`}
                    field="tradeEnabled"
                    compact
                />
                <button
                    type="button"
                    class="btn btn-ghost btn-xs min-h-9 min-w-9"
                    aria-label={`Remove ${market.exchange.name} assignment`}
                    title={`Remove ${market.exchange.name}`}
                    hx-delete={`/coins/${coinId}/assignments/${market.id}`}
                    hx-confirm={`This removes ${market.cryptocurrency.name} from ${market.exchange.name}, including trading and all chain assignments for this pair. The coin and exchange are kept.`}
                    data-confirm-title={`Remove ${market.exchange.name}?`}
                    data-confirm-label="Remove exchange"
                    hx-target={`#market-card-${market.id}`}
                    hx-swap="delete"
                    data-hx-disable="this"
                    hx-indicator="#coin-assignment-indicator"
                    {...{ "hx-status:5xx": "swap:none" }}
                >
                    <TrashIcon />
                </button>
            </header>

            <form
                id={`exchange-symbol-form-${market.id}`}
                class="flex flex-wrap items-end gap-2"
                hx-patch={`/coins/${coinId}/assignments/${market.id}`}
                hx-target="#coin-assignment-view"
                hx-swap="outerHTML"
                hx-indicator="#coin-assignment-indicator"
                data-hx-disable="find button[type=submit]"
                {...{
                    "hx-status:422": `target:#symbol-error-${market.id} swap:innerHTML`,
                    "hx-status:5xx": "swap:none",
                }}
            >
                <label
                    for={`exchange-symbol-${market.id}`}
                    class="flex min-w-0 flex-1 basis-40 flex-col gap-1"
                >
                    <span class="text-xs font-medium text-base-content/70">
                        Exchange symbol
                    </span>
                    <input
                        id={`exchange-symbol-${market.id}`}
                        type="text"
                        name="exchangeSymbol"
                        value={market.exchangeSymbol}
                        maxlength="255"
                        required
                        autocomplete="off"
                        class="input input-sm min-h-10 w-full bg-base-100 font-mono"
                        aria-describedby={`symbol-error-${market.id}`}
                    />
                </label>
                <button type="submit" class="btn btn-sm min-h-10 w-28">
                    Save symbol
                </button>
                <div
                    id={`symbol-error-${market.id}`}
                    role="alert"
                    class="empty:hidden w-full text-sm text-error"
                ></div>
            </form>

            <section
                class="flex flex-col gap-2"
                aria-label={`Chains on ${market.exchange.name}`}
            >
                <div class="flex items-center justify-between gap-2">
                    <h4 class="text-xs font-semibold uppercase tracking-wide text-base-content/60">
                        Chains{" "}
                        <span class="tabular-nums">({links.length})</span>
                    </h4>
                </div>
                <ul
                    id={`market-chains-list-${market.id}`}
                    class="flex flex-col gap-2"
                >
                    {links.map((link) => (
                        <ChainLinkRow
                            coinId={coinId}
                            marketId={market.id}
                            link={link}
                        />
                    ))}
                </ul>
                <MarketChainEmpty
                    marketId={market.id}
                    hidden={links.length > 0}
                />
                <form
                    class="flex flex-wrap items-end gap-2 pt-1"
                    hx-post={`/coins/${coinId}/assignments/${market.id}/chains`}
                    hx-target={`#market-chains-list-${market.id}`}
                    hx-swap="beforeend"
                    hx-indicator="#coin-assignment-indicator"
                    data-hx-disable="find button[type=submit]"
                    {...{
                        "hx-status:422": `target:#market-chain-error-${market.id} swap:innerHTML`,
                        "hx-status:5xx": "swap:none",
                    }}
                >
                    <label
                        for={`market-chain-combobox-${market.id}`}
                        class="flex min-w-0 flex-1 basis-40 flex-col gap-1"
                    >
                        <span class="text-xs font-medium text-base-content/70">
                            Link a chain
                        </span>
                        <Combobox
                            id={`market-chain-combobox-${market.id}`}
                            name="chainId"
                            label={`Chain to link on ${market.exchange.name}`}
                            endpoint={`/coins/${coinId}/assignments/${market.id}/available-chains/options`}
                            placeholder="Search chains"
                        />
                    </label>
                    <button
                        type="submit"
                        class="btn btn-outline btn-sm min-h-10 w-28"
                        data-combobox-submit="true"
                        disabled
                    >
                        <PathIcon /> Add chain
                    </button>
                    <div
                        id={`market-chain-error-${market.id}`}
                        role="alert"
                        class="empty:hidden w-full text-sm text-error"
                    ></div>
                </form>
            </section>
        </div>
    </article>
);

/** Small arrow used by the chain add button. */
const PathIcon = () => <ArrowRightIcon class="size-4" />;
