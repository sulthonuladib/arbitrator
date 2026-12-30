import type { PropsWithChildren } from "@kitajs/html";

import {
    formatAge,
    formatAmount,
    formatCompact,
    formatPrice,
    formatProfitPercentage,
    shortPrice,
} from "../../utils/format";
import {
    type CardSignal,
    type SignalExchange,
    signalId,
    type SignalMetrics,
} from "../pages/signal-frames";
import { ArrowRightIcon, ChevronRightIcon, PencilIcon } from "./icons";
import { signalColorClass } from "./signal";

/** How cards look; each device keeps its own choice (`card-view.ts`). */
export type CardView = "comfortable" | "compact";

/** One number as a card shows it. The markup only ever holds formatted digits. */
type MetricText = { html: string; title?: string };

const priceText = (value: number, label: string): MetricText => {
    const { text, zeros, rest } = shortPrice(value);

    return {
        html: zeros
            ? `${text}<sub class="mx-px text-[0.8em]">${zeros}</sub>${rest}`
            : text,
        title: `${label} ${formatPrice(value)}`,
    };
};

const openForText = (openFor: number | null): MetricText => ({
    html: openFor === null ? "" : formatAge(openFor),
    title: "How long this gap has been open",
});

/** The numbers of a card, for drawing it and for updating them in place. */
export function metricTexts(
    signal: SignalMetrics,
    view: CardView,
): Record<keyof SignalMetrics, MetricText> {
    if (view === "compact") {
        return {
            buyPrice: priceText(signal.buyPrice, "Buy price"),
            sellPrice: priceText(signal.sellPrice, "Sell price"),
            buyVolume: { html: formatAmount(signal.buyVolume) },
            sellVolume: { html: formatAmount(signal.sellVolume) },
            profitPercentage: {
                html: formatProfitPercentage(signal.profitPercentage).replace(
                    " ",
                    "",
                ),
            },
            profitVolume: {
                html: formatAmount(signal.profitVolume),
                title: "Profit in rupiah",
            },
            openFor: openForText(signal.openFor),
        };
    }

    return {
        buyPrice: { html: formatPrice(signal.buyPrice) },
        sellPrice: { html: formatPrice(signal.sellPrice) },
        buyVolume: { html: formatCompact(signal.buyVolume) },
        sellVolume: { html: formatCompact(signal.sellVolume) },
        profitPercentage: {
            html: formatProfitPercentage(signal.profitPercentage),
        },
        profitVolume: { html: formatCompact(signal.profitVolume) },
        openFor: openForText(signal.openFor),
    };
}

type BodyProps = {
    signal: CardSignal;
    texts: Record<keyof SignalMetrics, MetricText>;
};

const Metric = ({
    name,
    texts,
    title,
    class: className,
}: {
    name: keyof SignalMetrics;
    texts: BodyProps["texts"];
    title?: string;
    class?: string;
}) => (
    <span
        data-signal-metric={name}
        title={texts[name].title ?? title}
        class={className}
    >
        {texts[name].html}
    </span>
);

/** Text that copies itself when clicked (handled by `copy-to-clipboard.js`). */
const CopyText = ({
    value,
    label = `Copy ${value}`,
    class: className,
    children,
}: PropsWithChildren<{ value: string; label?: string; class: string }>) => (
    <span
        class={`cursor-pointer transition-opacity select-none hover:opacity-90 active:opacity-70 ${className}`}
        data-clipboard-text={value}
        role="button"
        tabindex="0"
        title={label}
    >
        {children}
    </span>
);

const EditButton = ({
    signal,
    class: className,
}: {
    signal: CardSignal;
    class: string;
}) => (
    <button
        type="button"
        class={`btn btn-ghost btn-xs ${className}`}
        aria-label={`Edit assignments for ${signal.coin.name}`}
        title={`Edit assignments for ${signal.coin.name}`}
        data-open-dialog="coin_assignment_dialog"
        hx-get={`/coins/${signal.coin.id}/assignment-modal`}
        hx-target="#coin_assignment_dialog_content"
        hx-swap="innerHTML"
    >
        <PencilIcon />
    </button>
);

/** Both exchanges usually call the coin the same; some rename it. */
const exchangeSymbols = (signal: CardSignal) => [
    ...new Set([signal.buyExchangeSymbol, signal.sellExchangeSymbol]),
];

/*
  Logos only, no exchange names: those live in `alt` and the `title` tooltip.
  They load eagerly: lazy loading left the `alt` text showing in the logo's box
  while the handful of exchange logos were still in flight.
*/
const ExchangeLogo = ({
    exchange,
    class: className,
}: {
    exchange: SignalExchange;
    class: string;
}) => (
    <img
        src={exchange.logo}
        alt={exchange.name}
        title={exchange.name}
        class={`object-contain ${className}`}
    />
);

const ComfortableBody = ({ signal, texts }: BodyProps) => {
    const symbol = signal.coin.symbol.toUpperCase();

    return (
        <div class="card-body gap-2 p-2.5 font-bold tabular-nums">
            <header class="flex items-center justify-between gap-1.5">
                <div class="flex min-w-0 items-center gap-1.5">
                    <CopyText value={symbol} class="truncate text-sm">
                        <span safe>{symbol}</span>
                    </CopyText>
                    {/* `bg-none` drops daisyUI's noise texture. With one on every
                        card, even invisible, Chromium repainted this page nonstop. */}
                    <CopyText
                        value={String(signal.cmcId)}
                        label="Copy CMC ID"
                        class="badge badge-sm border-base-300 bg-base-100 bg-none font-mono text-base-content"
                    >
                        ID {signal.cmcId}
                    </CopyText>
                </div>
                <EditButton signal={signal} class="min-h-8 min-w-8" />
            </header>

            <dl class="grid grid-cols-[auto_1fr] items-baseline gap-x-2 gap-y-0.5 text-sm">
                <dt class="opacity-90">Buy price</dt>
                <dd class="text-right">
                    <Metric name="buyPrice" texts={texts} />
                </dd>
                <dt class="opacity-90">Sell price</dt>
                <dd class="text-right">
                    <Metric name="sellPrice" texts={texts} />
                </dd>
            </dl>

            <div class="text-center">
                <p class="signal-color text-3xl">
                    <Metric name="profitPercentage" texts={texts} />
                </p>
                <p class="text-sm opacity-90">
                    Profit <Metric name="profitVolume" texts={texts} />
                </p>
            </div>

            <div class="flex flex-wrap items-center justify-center gap-1.5">
                {exchangeSymbols(signal).map((name) => (
                    <CopyText
                        value={name}
                        class="signal-bg rounded-box px-4 py-2 text-lg"
                    >
                        <span safe>{name.toUpperCase()}</span>
                    </CopyText>
                ))}
            </div>

            <div class="flex items-center justify-center gap-2">
                <ExchangeLogo
                    exchange={signal.buyExchange}
                    class="size-12 2xl:size-10"
                />
                <ArrowRightIcon class="signal-color size-5 shrink-0 2xl:size-4" />
                <ExchangeLogo
                    exchange={signal.sellExchange}
                    class="size-12 2xl:size-10"
                />
            </div>

            <dl class="grid grid-cols-[auto_1fr] items-baseline gap-x-2 text-sm">
                <dt class="opacity-90">Buy volume</dt>
                <dd class="text-right">
                    <Metric name="buyVolume" texts={texts} />
                </dd>
                <dt class="opacity-90">Sell volume</dt>
                <dd class="text-right">
                    <Metric name="sellVolume" texts={texts} />
                </dd>
                {signal.openFor === null ? null : (
                    <>
                        <dt class="opacity-90">Open for</dt>
                        <dd class="text-right">
                            <Metric name="openFor" texts={texts} />
                        </dd>
                    </>
                )}
            </dl>
        </div>
    );
};

/** Long symbols, and pairs of them, shrink to stay between the logos. */
function symbolSize(names: string[]): string {
    const { length } = names.join("");

    if (names.length > 1 || length > 8) return "px-0.5 text-[0.65rem]";

    if (length > 6) return "px-1 text-xs";

    return length > 4 ? "px-1 text-sm" : "px-2 text-base";
}

/** Labels a row whose left side is the buy, and right side the sell. */
const Caption = ({ children }: PropsWithChildren) => (
    <p class="text-center text-xs leading-none font-normal opacity-70">
        {children}
    </p>
);

/** About half as tall: a row per pair of numbers, buy on the left. */
const CompactBody = ({ signal, texts }: BodyProps) => {
    const names = exchangeSymbols(signal);

    return (
        <div class="px-2 pt-1 pb-1.5 font-bold whitespace-nowrap tabular-nums">
            <header class="flex items-center justify-between">
                <CopyText
                    value={String(signal.cmcId)}
                    label="Copy CMC ID"
                    class="text-sm font-normal opacity-70"
                >
                    ID {signal.cmcId}
                </CopyText>
                <span class="flex items-center gap-0.5">
                    <Metric
                        name="openFor"
                        texts={texts}
                        class="text-xs font-normal opacity-70"
                    />
                    <EditButton
                        signal={signal}
                        class="btn-square -mr-1 size-5"
                    />
                </span>
            </header>

            <Caption>Profit</Caption>
            <p class="flex items-baseline justify-between gap-1 text-[1.35rem] leading-tight">
                <Metric
                    name="profitPercentage"
                    texts={texts}
                    class="signal-color"
                />
                <Metric name="profitVolume" texts={texts} />
            </p>

            <Caption>Price</Caption>
            <p class="mb-1 flex justify-between gap-1 text-sm leading-tight">
                <Metric name="buyPrice" texts={texts} />
                <Metric name="sellPrice" texts={texts} />
            </p>

            <div class="mb-1.5 flex items-center justify-between">
                <ExchangeLogo
                    exchange={signal.buyExchange}
                    class="size-8 shrink-0 rounded-full max-sm:size-7"
                />
                <ChevronRightIcon class="signal-color size-3 shrink-0" />
                <span class="flex min-w-0 gap-0.5">
                    {names.map((name) => (
                        <CopyText
                            value={name}
                            class={`signal-bg flex h-8 min-w-0 items-center rounded-md ${symbolSize(names)}`}
                        >
                            <span class="truncate" safe>
                                {name.toUpperCase()}
                            </span>
                        </CopyText>
                    ))}
                </span>
                <ChevronRightIcon class="signal-color size-3 shrink-0" />
                <ExchangeLogo
                    exchange={signal.sellExchange}
                    class="size-8 shrink-0 rounded-full max-sm:size-7"
                />
            </div>

            <Caption>Volume</Caption>
            <p class="flex justify-between gap-1 text-sm leading-tight">
                <Metric
                    name="buyVolume"
                    texts={texts}
                    title="Buy volume in rupiah"
                />
                <Metric
                    name="sellVolume"
                    texts={texts}
                    title="Sell volume in rupiah"
                />
            </p>
        </div>
    );
};

/** Drawn in the browser by `signal-stream.ts`, which also keeps it current. */
export const SignalCard = ({
    signal,
    view,
}: {
    signal: CardSignal;
    view: CardView;
}) => {
    const { buyExchange, sellExchange } = signal;
    const Body = view === "compact" ? CompactBody : ComfortableBody;

    return (
        <article
            // Not an `id`: two lists can show the same signal.
            data-signal-id={signalId(signal)}
            data-signal-node="true"
            data-theme="light"
            data-buy-slug={buyExchange.slug}
            data-sell-slug={sellExchange.slug}
            data-route={`${buyExchange.baseCurrency}-${sellExchange.baseCurrency}`}
            data-profit-percentage={signal.profitPercentage}
            data-profit-volume={signal.profitVolume}
            class={`card border border-base-300 bg-base-100 text-base-content shadow-lg ${signalColorClass(
                buyExchange.baseCurrency,
                sellExchange.baseCurrency,
            )}`}
        >
            <Body signal={signal} texts={metricTexts(signal, view)} />
        </article>
    );
};
