import type { UnpricedCoin, UnpricedState } from "@arbitrator/lister/types";

import { formatPrice } from "../../utils/format";
import { ArrowRightIcon } from "./icons";

export const UNPRICED_STATE_LABELS: Record<UnpricedState, string> = {
    "no-message": "No message",
    "no-liquidity": "No liquidity",
    "one-sided": "One side",
};

const STATE_BADGE: Record<UnpricedState, string> = {
    "no-message": "badge-neutral",
    "no-liquidity": "badge-warning",
    "one-sided": "badge-info",
};

const STATE_TEXT: Record<UnpricedState, string> = {
    "no-message": "text-base-content/60",
    "no-liquidity": "text-warning",
    "one-sided": "text-info",
};

const Muted = ({ label }: { label: string }) => (
    <span class="text-base-content/40">
        <span aria-hidden="true">—</span>
        <span class="sr-only">{label}</span>
    </span>
);

const PriceCell = ({ value, label }: { value: number | null; label: string }) =>
    value === null ? (
        <Muted label={`${label} not received`} />
    ) : value <= 0 ? (
        <span class="text-sm text-base-content/50">0</span>
    ) : (
        <span class="tabular-nums">{formatPrice(value)}</span>
    );

export const UnpricedCoinRow = (props: UnpricedCoin) => {
    const coin = props.cryptocurrency;

    return (
        <tr id={`unpriced-${props.id.replace(":", "-")}`}>
            <td class="w-full sm:w-auto">
                <div class="flex items-center gap-3">
                    <div class="avatar shrink-0">
                        <div class="mask mask-circle size-8">
                            {/* decorative: the coin name sits next to it */}
                            <img src={coin.logo} alt="" loading="lazy" />
                        </div>
                    </div>
                    <div class="min-w-0">
                        <div class="truncate font-medium">
                            <span safe>{coin.name}</span>{" "}
                            <span
                                class="text-sm font-normal text-base-content/60"
                                safe
                            >
                                {coin.symbol}
                            </span>
                        </div>
                        <div
                            class={`truncate text-xs ${STATE_TEXT[props.state]}`}
                        >
                            <span safe>
                                {UNPRICED_STATE_LABELS[props.state]}
                            </span>
                            <span class="text-base-content/60 sm:hidden" safe>
                                {` · ${props.exchange.name}`}
                            </span>
                        </div>
                    </div>
                </div>
            </td>
            <td class="hidden whitespace-nowrap sm:table-cell">
                <div class="flex items-center gap-2">
                    <div class="avatar shrink-0">
                        <div class="mask mask-circle size-6">
                            {/* decorative: the exchange name sits next to it */}
                            <img
                                src={props.exchange.logo}
                                alt=""
                                loading="lazy"
                            />
                        </div>
                    </div>
                    <span safe>{props.exchange.name}</span>
                </div>
            </td>
            <td class="hidden whitespace-nowrap sm:table-cell">
                <span class="font-mono text-sm" safe>
                    {props.exchangeSymbol}
                </span>
            </td>
            <td class="hidden whitespace-nowrap md:table-cell">
                <span class={`badge badge-sm ${STATE_BADGE[props.state]}`} safe>
                    {UNPRICED_STATE_LABELS[props.state]}
                </span>
            </td>
            <td class="hidden whitespace-nowrap text-right lg:table-cell">
                <PriceCell value={props.buyPrice} label="Buy price" />
            </td>
            <td class="hidden whitespace-nowrap text-right lg:table-cell">
                <PriceCell value={props.sellPrice} label="Sell price" />
            </td>
            <td class="text-right">
                <button
                    type="button"
                    class="btn btn-ghost btn-square btn-sm"
                    aria-label={`Manage assignments for ${coin.name}`}
                    title={`Manage ${coin.name}`}
                    data-open-dialog="coin_assignment_dialog"
                    hx-get={`/coins/${coin.id}/assignment-modal`}
                    hx-target="#coin_assignment_dialog_content"
                    hx-swap="innerHTML"
                >
                    <ArrowRightIcon />
                </button>
            </td>
        </tr>
    );
};
