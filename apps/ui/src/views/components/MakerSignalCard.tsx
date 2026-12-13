import type { PriceGapSignal } from "@arbitrator/lister/types";

import { formatPrice, formatProfitPercentage } from "../../utils";
import { ArrowRightIcon } from "./icons";
import { signalColorClass } from "./signal";
import { ExchangeSymbolBadge } from "./SignalCard";

export function makerCardId(signal: PriceGapSignal): string {
    return `maker-card-${signal.cmcId}-${signal.buyExchange.id}-${signal.sellExchange.id}`;
}

/**
 * When one side last traded. The text is deliberately time-independent so a
 * card's HTML only changes when a price or timestamp does: `maker-board.ts`
 * replaces it with a live relative age (`12s`) every second and after every
 * swap. Rendering the age on the server would change every card on every tick
 * and defeat the per-card diff.
 */
const SideAge = ({ at, side }: { at: number; side: "Buy" | "Sell" }) => {
    const iso = new Date(at).toISOString();
    return (
        <time
            datetime={iso}
            data-age-at={String(at)}
            title={`${side} side last updated ${iso}`}
            class="tabular-nums"
        >
            {iso.slice(11, 19)}
        </time>
    );
};

/**
 * One maker (last-price) signal. Same visual language as `SignalCard`, but
 * there is no volume: a last price is not size you can take, it is where a
 * resting order on the cheaper venue might fill. Both prices are IDR.
 */
export const MakerSignalCard = ({ signal }: { signal: PriceGapSignal }) => {
    const {
        cmcId,
        coin,
        buyExchange,
        sellExchange,
        buyExchangeSymbol,
        sellExchangeSymbol,
        buyPrice,
        sellPrice,
        buyUpdatedAt,
        sellUpdatedAt,
        gapPercentage,
    } = signal;

    return (
        <article
            id={makerCardId(signal)}
            data-signal-node="true"
            data-theme="light"
            data-buy-slug={buyExchange.slug}
            data-sell-slug={sellExchange.slug}
            data-route={`${buyExchange.baseCurrency}-${sellExchange.baseCurrency}`}
            data-gap-percentage={gapPercentage}
            class={`card border border-base-300 bg-base-100 text-base-content shadow-lg ${signalColorClass(
                buyExchange.baseCurrency,
                sellExchange.baseCurrency,
            )}`}
        >
            <div class="card-body gap-2 p-2.5 font-bold">
                <header class="flex min-w-0 items-center gap-1.5">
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
                </header>

                <dl class="grid grid-cols-[auto_1fr] items-baseline gap-x-2 gap-y-0.5 text-sm font-bold">
                    <dt class="whitespace-nowrap opacity-90">
                        Buy
                        <span class="sr-only"> last price</span>
                    </dt>
                    <dd class="text-right font-bold tabular-nums">
                        {formatPrice(buyPrice)}
                    </dd>
                    <dt class="whitespace-nowrap opacity-90">
                        Sell
                        <span class="sr-only"> last price</span>
                    </dt>
                    <dd class="text-right font-bold tabular-nums">
                        {formatPrice(sellPrice)}
                    </dd>
                </dl>

                {/*
                  Short labels and ages on their own line: an IDR price can be
                  14 characters (WBTC), which leaves a 6/8-column card no room
                  for "Buy last 1m 08s" beside it.
                */}
                <p class="flex justify-between gap-2 whitespace-nowrap text-xs font-semibold opacity-60">
                    <span>
                        Buy <SideAge at={buyUpdatedAt} side="Buy" />
                    </span>
                    <span>
                        Sell <SideAge at={sellUpdatedAt} side="Sell" />
                    </span>
                </p>

                <p class="signal-color text-center text-3xl font-bold tabular-nums">
                    {formatProfitPercentage(gapPercentage)}
                </p>

                <div class="flex flex-wrap items-center justify-center gap-1.5">
                    <ExchangeSymbolBadge
                        buyExchangeSymbol={buyExchangeSymbol}
                        sellExchangeSymbol={sellExchangeSymbol}
                    />
                </div>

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
            </div>
        </article>
    );
};
