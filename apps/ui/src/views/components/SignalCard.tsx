import type { OpportunitySignal } from "@arbitrator/lister/types";

import {
    formatCompact,
    formatPrice,
    formatProfitPercentage,
} from "../../utils";
import { ArrowRightIcon, PencilIcon } from "./icons";
import { signalColorClass } from "./signal";

/** A badge that copies its value when clicked (handled by `copy-to-clipboard.js`). */
const CopyBadge = ({ value }: { value: string }) => (
    <span
        class="signal-bg rounded-box cursor-pointer select-none px-4 py-2 text-lg font-bold transition-opacity hover:opacity-90 active:opacity-70"
        data-clipboard-text={value}
        role="button"
        tabindex="0"
        title={`Copy ${value}`}
    >
        {value.toUpperCase()}
    </span>
);

const ExchangeSymbolBadge = (x: {
    buyExchangeSymbol: string;
    sellExchangeSymbol: string;
}) => {
    if (x.buyExchangeSymbol === x.sellExchangeSymbol) {
        return <CopyBadge value={x.buyExchangeSymbol} />;
    }

    return (
        <>
            <CopyBadge value={x.buyExchangeSymbol} />
            <CopyBadge value={x.sellExchangeSymbol} />
        </>
    );
};

type Props = {
    signal: OpportunitySignal;
};

export const SignalCard = ({ signal }: Props) => {
    const {
        cmcId,
        coin,
        buyExchange,
        sellExchange,
        buyExchangeSymbol,
        sellExchangeSymbol,
        buyPrice,
        sellPrice,
        buyVolume,
        sellVolume,
        profitPercentage,
        profitVolume,
    } = signal;

    return (
        <article
            id={`signal-card-${cmcId}-${buyExchange.id}-${sellExchange.id}`}
            data-signal-node="true"
            data-theme="light"
            data-buy-slug={buyExchange.slug}
            data-sell-slug={sellExchange.slug}
            data-route={`${buyExchange.baseCurrency}-${sellExchange.baseCurrency}`}
            data-profit-percentage={profitPercentage}
            data-profit-volume={profitVolume}
            class={`card border border-base-300 bg-base-100 text-base-content shadow-lg ${signalColorClass(
                buyExchange.baseCurrency,
                sellExchange.baseCurrency,
            )}`}
        >
            <div class="card-body gap-2 p-2.5 font-bold">
                <header class="flex items-center justify-between gap-1.5">
                    <div class="flex min-w-0 items-center gap-1.5">
                        <span
                            class="cursor-pointer truncate text-sm font-bold transition-opacity hover:opacity-90 active:opacity-70"
                            data-clipboard-text={coin.symbol.toUpperCase()}
                            role="button"
                            tabindex="0"
                            title={`Copy ${coin.symbol.toUpperCase()}`}
                            safe
                        >
                            {coin.symbol.toUpperCase()}
                        </span>
                        <span
                            class="badge badge-sm cursor-pointer border-base-300 bg-base-100 font-mono font-bold text-base-content transition-opacity hover:opacity-90 active:opacity-70"
                            data-clipboard-text={String(cmcId)}
                            role="button"
                            tabindex="0"
                            title="Copy CMC ID"
                        >
                            ID {cmcId}
                        </span>
                    </div>
                    <button
                        type="button"
                        class="btn btn-ghost btn-xs min-h-8 min-w-8"
                        aria-label={`Edit assignments for ${coin.name}`}
                        title={`Edit assignments for ${coin.name}`}
                        data-open-dialog="coin_assignment_dialog"
                        hx-get={`/coins/${coin.id}/assignment-modal`}
                        hx-target="#coin_assignment_dialog_content"
                        hx-swap="innerHTML"
                    >
                        <PencilIcon />
                    </button>
                </header>

                <dl class="grid grid-cols-[auto_1fr] items-baseline gap-x-2 gap-y-0.5 text-sm font-bold">
                    <dt class="opacity-90">Buy price</dt>
                    <dd
                        class="text-right font-bold tabular-nums"
                        data-signal-metric="buyPrice"
                    >
                        {formatPrice(buyPrice)}
                    </dd>
                    <dt class="opacity-90">Sell price</dt>
                    <dd
                        class="text-right font-bold tabular-nums"
                        data-signal-metric="sellPrice"
                    >
                        {formatPrice(sellPrice)}
                    </dd>
                </dl>

                <div class="text-center">
                    <p
                        class="signal-color text-3xl font-bold tabular-nums"
                        data-signal-metric="profitPercentage"
                    >
                        {formatProfitPercentage(profitPercentage)}
                    </p>
                    <p class="text-sm font-bold opacity-90">
                        Profit{" "}
                        <span
                            class="font-bold tabular-nums"
                            data-signal-metric="profitVolume"
                        >
                            {formatCompact(profitVolume)}
                        </span>
                    </p>
                </div>

                <div class="flex flex-wrap items-center justify-center gap-1.5">
                    <ExchangeSymbolBadge
                        buyExchangeSymbol={buyExchangeSymbol}
                        sellExchangeSymbol={sellExchangeSymbol}
                    />
                    {/*
          <span
            class="signal-bg rounded-box px-4 py-2 text-lg font-bold"
            title={buyExchange.name}
            safe
          >
            {buyExchangeSymbol}
          </span>
          <span
            class="signal-bg rounded-box px-4 py-2 text-lg font-bold"
            title={sellExchange.name}
            safe
          >
            {sellExchangeSymbol}
          </span>
					*/}
                </div>

                {/*
                  Logos only, no exchange names: the label was truncated to a
                  few characters in the 6/8-column layout anyway. The name now
                  lives in `alt` and the `title` tooltip. They load eagerly:
                  lazy loading left the `alt` text showing in a 48px box while
                  the handful of exchange logos were still in flight.
                */}
                <div class="flex items-center justify-center gap-2">
                    <img
                        src={buyExchange.logo}
                        alt={buyExchange.name}
                        title={buyExchange.name}
                        class="size-12 object-contain 2xl:size-10"
                    />
                    <ArrowRightIcon class="signal-color size-5 shrink-0 2xl:size-4" />
                    <img
                        src={sellExchange.logo}
                        alt={sellExchange.name}
                        title={sellExchange.name}
                        class="size-12 object-contain 2xl:size-10"
                    />
                </div>

                <dl class="grid grid-cols-[auto_1fr] items-baseline gap-x-2 text-sm font-bold">
                    <dt class="opacity-90">Buy volume</dt>
                    <dd
                        class="text-right font-bold tabular-nums"
                        data-signal-metric="buyVolume"
                    >
                        {formatCompact(buyVolume)}
                    </dd>
                    <dt class="opacity-90">Sell volume</dt>
                    <dd
                        class="text-right font-bold tabular-nums"
                        data-signal-metric="sellVolume"
                    >
                        {formatCompact(sellVolume)}
                    </dd>
                </dl>
            </div>
        </article>
    );
};
