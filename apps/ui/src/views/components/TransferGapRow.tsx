import type { TransferGap, TransferGapIssue } from "@arbitrator/lister/types";

import { dateFormatter, timeAgo } from "../../utils";
import { ArrowRightIcon } from "./icons";
import { StateLabel, type StateTone } from "./StateLabel";

export const TRANSFER_GAP_ISSUE_LABELS: Record<TransferGapIssue, string> = {
    "chain-disabled": "Chain disabled",
    "trade-disabled": "Trade disabled",
    "no-chain": "No chain",
    "no-market": "No market",
};

const ISSUE_TONE: Record<TransferGapIssue, StateTone> = {
    "chain-disabled": "error",
    "trade-disabled": "warning",
    "no-chain": "info",
    "no-market": "muted",
};

const Muted = ({ label }: { label: string }) => (
    <span class="text-base-content/60">
        <span aria-hidden="true">—</span>
        <span class="sr-only">{label}</span>
    </span>
);

const When = ({ date, class: className }: { date: Date; class?: string }) => (
    <time
        class={className}
        datetime={date.toISOString()}
        title={dateFormatter.format(date)}
        safe
    >
        {timeAgo(date)}
    </time>
);

/** On is quiet; only an off flag draws the eye, with when it went off. */
const FlagCell = ({
    label,
    enabled,
    disabledAt,
}: {
    label: string;
    enabled: boolean | null;
    disabledAt: Date | null;
}) => (
    <td class="hidden whitespace-nowrap @6xl:table-cell">
        {enabled === null ? (
            <Muted label={`${label} not applicable`} />
        ) : enabled ? (
            <span class="text-sm text-base-content/50">On</span>
        ) : (
            <span class="flex flex-col">
                <span class="text-sm font-medium text-error">Off</span>
                {disabledAt ? (
                    <When
                        date={disabledAt}
                        class="text-xs text-base-content/60"
                    />
                ) : null}
            </span>
        )}
    </td>
);

export const TransferGapRow = (props: TransferGap) => {
    const coin = props.cryptocurrency;

    return (
        <tr id={`transfer-gap-${props.id.replace(":", "-")}`}>
            <td class="w-full sm:w-auto">
                <div class="flex items-center gap-3">
                    <div class="avatar shrink-0">
                        <div class="mask mask-circle size-8">
                            {/* decorative: the coin name sits next to it */}
                            <img src={coin.logo} alt="" loading="lazy" />
                        </div>
                    </div>
                    <div class="min-w-0">
                        <div class="font-medium wrap-anywhere sm:wrap-break-word">
                            <span safe>{coin.name}</span>{" "}
                            <span
                                class="text-sm font-normal text-base-content/60"
                                safe
                            >
                                {coin.symbol}
                            </span>
                        </div>
                        <div class="text-xs text-base-content/70 md:hidden">
                            <StateLabel
                                tone={ISSUE_TONE[props.issue]}
                                label={TRANSFER_GAP_ISSUE_LABELS[props.issue]}
                            />
                            <span class="text-base-content/60 sm:hidden" safe>
                                {props.exchange
                                    ? ` · ${props.exchange.name}`
                                    : ""}
                            </span>
                        </div>
                    </div>
                </div>
            </td>
            <td class="hidden text-sm md:table-cell">
                <StateLabel
                    tone={ISSUE_TONE[props.issue]}
                    label={TRANSFER_GAP_ISSUE_LABELS[props.issue]}
                />
            </td>
            <td class="hidden whitespace-nowrap sm:table-cell">
                {props.exchange ? (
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
                ) : (
                    <Muted label="Not listed" />
                )}
            </td>
            <td class="hidden whitespace-nowrap sm:table-cell">
                {props.chain ? (
                    <span
                        title={props.chain.name}
                        class="font-mono text-sm"
                        safe
                    >
                        {props.chain.code}
                    </span>
                ) : (
                    <Muted label="No chain" />
                )}
            </td>
            <FlagCell
                label="Trade"
                enabled={props.tradeEnabled}
                disabledAt={props.tradeDisabledAt}
            />
            <FlagCell
                label="Deposit"
                enabled={props.depositEnabled}
                disabledAt={props.depositDisabledAt}
            />
            <FlagCell
                label="Withdraw"
                enabled={props.withdrawEnabled}
                disabledAt={props.withdrawDisabledAt}
            />
            <td class="hidden whitespace-nowrap text-sm text-base-content/70 @3xl:table-cell">
                {props.disabledAt ? (
                    <When date={props.disabledAt} />
                ) : (
                    <Muted label="Never disabled" />
                )}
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
