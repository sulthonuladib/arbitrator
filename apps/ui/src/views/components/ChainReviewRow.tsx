import type { ChainReview } from "@arbitrator/lister/types";

/** Opens the assign dialog at a given URL (picker or straight to confirm). */
const assignOpener = (url: string) => ({
    "aria-haspopup": "dialog" as const,
    "aria-controls": "chain-assign-dialog",
    "aria-expanded": "false",
    "data-open-dialog": "chain-assign-dialog",
    "hx-get": url,
    "hx-target": "#chain-assign-content",
    "hx-swap": "innerHTML",
    "hx-indicator": "#chain-assign-content-indicator",
});

/** `Bybit (ARBI)`, `Bitget (Morph)`: who uses the chain, and what they call it. */
const ExchangeUsage = ({ usage }: { usage: ChainReview["exchanges"] }) => (
    <ul class="flex flex-col gap-1">
        {usage.map((exchange) => (
            <li class="flex items-center gap-2">
                <div class="avatar shrink-0">
                    <div class="mask mask-circle size-5">
                        {/* decorative: the exchange name sits next to it */}
                        <img src={exchange.logo} alt="" loading="lazy" />
                    </div>
                </div>
                <span class="whitespace-nowrap text-sm" safe>
                    {exchange.name}
                </span>
                <span
                    class="truncate font-mono text-xs text-base-content/60"
                    safe
                >
                    {exchange.labels.join(", ")}
                </span>
            </li>
        ))}
    </ul>
);

export const ChainReviewRow = (props: ChainReview) => {
    const exchangeNames = props.exchanges.map((exchange) => exchange.name);

    return (
        <tr id={`chain-review-${props.id}`}>
            <td class="w-full sm:w-auto">
                {/* A table cell grows to its content, so `truncate` needs a
                    cap: below `sm` the exchange list would push the actions
                    off a 320px screen. */}
                <div class="min-w-0 max-w-[calc(100vw-12rem)] sm:max-w-none">
                    <div class="truncate font-mono font-medium" safe>
                        {props.code}
                    </div>
                    {props.name.toUpperCase() ===
                    props.code.toUpperCase() ? null : (
                        <div class="truncate text-sm text-base-content/70" safe>
                            {props.name}
                        </div>
                    )}
                    <div
                        class="truncate text-xs text-base-content/60 sm:hidden"
                        safe
                    >
                        {exchangeNames.join(", ")}
                    </div>
                    {props.suggestion ? (
                        <div class="truncate text-xs text-success lg:hidden">
                            <span>Looks like </span>
                            <span class="font-mono" safe>
                                {props.suggestion.chain.code}
                            </span>
                        </div>
                    ) : null}
                </div>
            </td>
            <td class="hidden max-w-72 sm:table-cell">
                <ExchangeUsage usage={props.exchanges} />
            </td>
            <td class="hidden whitespace-nowrap text-right tabular-nums md:table-cell">
                <span safe>{props.coins}</span>
            </td>
            <td class="hidden lg:table-cell">
                {props.suggestion ? (
                    <button
                        type="button"
                        class="btn btn-ghost btn-sm h-auto min-h-8 flex-col items-start gap-0 py-1 text-left font-normal"
                        aria-label={`Assign ${props.code} to ${props.suggestion.chain.name}`}
                        {...assignOpener(
                            `/chain-review/${props.id}/assign/confirm?targetChainId=${props.suggestion.chain.id}`,
                        )}
                    >
                        <span class="font-mono text-sm text-success" safe>
                            {props.suggestion.chain.code}
                        </span>
                        <span class="text-xs text-base-content/60">
                            <span safe>{props.suggestion.sharedContracts}</span>{" "}
                            of <span safe>{props.coins}</span> contracts match
                        </span>
                    </button>
                ) : (
                    <span class="text-base-content/40">
                        <span aria-hidden="true">—</span>
                        <span class="sr-only">No suggestion</span>
                    </span>
                )}
            </td>
            <td>
                <div class="flex justify-end gap-1">
                    <button
                        type="button"
                        class="btn btn-sm btn-primary"
                        aria-label={`Assign ${props.code} to a known chain`}
                        {...assignOpener(`/chain-review/${props.id}/assign`)}
                    >
                        Assign
                    </button>
                    <button
                        type="button"
                        class="btn btn-sm btn-ghost"
                        aria-label={`Keep ${props.code} as its own chain`}
                        title="It is a network of its own: stop asking"
                        hx-patch={`/chain-review/${props.id}/keep`}
                        hx-swap="none"
                        data-hx-disable="this"
                    >
                        Keep
                    </button>
                </div>
            </td>
        </tr>
    );
};
