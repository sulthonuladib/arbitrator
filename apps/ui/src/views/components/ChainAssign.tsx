import type { ChainAliasPreview } from "@arbitrator/lister/types";

import { ArrowRightIcon, SearchIcon } from "./icons";

type ChainRef = { id: number; name: string; code: string };

const STEP_TARGET = "#chain-assign-content";
const INDICATOR = "#chain-assign-content-indicator";

/** Selecting a candidate only moves to the confirm step. */
const CandidateButton = ({
    sourceId,
    chain,
    note,
}: {
    sourceId: number;
    chain: ChainRef;
    note?: JSX.Element;
}) => (
    <li>
        <button
            type="button"
            class="flex min-h-14 w-full items-center justify-between gap-3 rounded-field bg-base-200 px-3 py-2 text-left hover:bg-base-300 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
            aria-label={`Select ${chain.name} (${chain.code})`}
            hx-get={`/chain-review/${sourceId}/assign/confirm?targetChainId=${chain.id}`}
            hx-target={STEP_TARGET}
            hx-swap="innerHTML"
            hx-indicator={INDICATOR}
        >
            <span class="min-w-0">
                <span class="block break-words font-medium" safe>
                    {chain.name}
                </span>
                <span
                    class="block break-all font-mono text-xs text-base-content/70"
                    safe
                >
                    {chain.code}
                </span>
                {note ?? null}
            </span>
            <span class="flex shrink-0 items-center gap-2 text-sm font-medium">
                Select <ArrowRightIcon />
            </span>
        </button>
    </li>
);

/** Search results: known chains only (`GET /chain-review/:id/assign/chains`). */
export const ChainCandidates = ({
    sourceId,
    search,
    chains,
}: {
    sourceId: number;
    search: string;
    chains: ChainRef[];
}) =>
    chains.length === 0 ? (
        <p class="rounded-box border border-base-300 px-3 py-3 text-center text-sm text-base-content/70">
            {search ? (
                <>
                    No known chain matches{" "}
                    <span class="font-medium" safe>
                        {search}
                    </span>
                    . If it is a network of its own, close this and choose Keep.
                </>
            ) : (
                "Search by name or code, like Arbitrum or ARB."
            )}
        </p>
    ) : (
        <ul class="flex flex-col gap-2">
            {chains.map((chain) => (
                <CandidateButton sourceId={sourceId} chain={chain} />
            ))}
        </ul>
    );

const usageText = (preview: ChainAliasPreview) =>
    preview.exchanges
        .map(({ exchange, links }) => `${exchange.name} (${links})`)
        .join(", ");

/** Step 1: pick the known chain this name means. */
export const ChainAssignPicker = ({
    preview,
    chains,
}: {
    preview: ChainAliasPreview;
    chains: ChainRef[];
}) => {
    const source = preview.source;

    return (
        <div class="flex flex-col gap-4">
            <div>
                <h3 class="text-base font-semibold">
                    Which chain is{" "}
                    <span class="font-mono" safe>
                        {source.code}
                    </span>
                    ?
                </h3>
                <p class="mt-1 text-sm text-base-content/70">
                    Used by{" "}
                    <span safe>{usageText(preview) || "no exchange"}</span>.
                </p>
            </div>

            {preview.suggestions.length > 0 ? (
                <section aria-labelledby="chain-assign-suggestions">
                    <h4
                        id="chain-assign-suggestions"
                        class="mb-2 text-sm font-medium"
                    >
                        Same contracts on other exchanges
                    </h4>
                    <ul class="flex flex-col gap-2">
                        {preview.suggestions.map((suggestion) => (
                            <CandidateButton
                                sourceId={source.id}
                                chain={suggestion.chain}
                                note={
                                    <span class="block text-xs text-success">
                                        <span safe>
                                            {suggestion.sharedContracts}
                                        </span>{" "}
                                        {suggestion.sharedContracts === 1
                                            ? "coin shares its contract"
                                            : "coins share their contract"}
                                    </span>
                                }
                            />
                        ))}
                    </ul>
                </section>
            ) : null}

            <section class="flex flex-col gap-2">
                <form
                    hx-get={`/chain-review/${source.id}/assign/chains`}
                    hx-target="#chain-assign-candidates"
                    hx-swap="innerHTML"
                    hx-trigger="submit, input delay:300ms, search"
                    hx-sync="#chain-assign-candidates:replace"
                    hx-indicator="#chain-assign-search-indicator"
                >
                    <label class="input min-h-11 w-full">
                        <span class="sr-only">Search known chains</span>
                        <SearchIcon />
                        <input
                            type="search"
                            name="search"
                            placeholder="Search known chains"
                            autocomplete="off"
                            data-autofocus
                        />
                        <span
                            id="chain-assign-search-indicator"
                            class="htmx-indicator loading loading-spinner loading-xs"
                        ></span>
                    </label>
                </form>
                <div
                    id="chain-assign-candidates"
                    role="status"
                    aria-live="polite"
                >
                    <ChainCandidates
                        sourceId={source.id}
                        search=""
                        chains={chains}
                    />
                </div>
            </section>

            <div class="flex justify-end border-t border-base-300 pt-4">
                <button
                    type="button"
                    class="btn min-h-11"
                    hx-on:click="this.closest('dialog').close()"
                >
                    Cancel
                </button>
            </div>
        </div>
    );
};

/** Inline error for the confirm step (422 from the assign request). */
export const ChainAssignError = ({ message }: { message: string }) => (
    <p class="text-sm text-error" safe>
        {message}
    </p>
);

/**
 * Step 2: say exactly what happens, then assign. The dialog closes only once
 * the server confirms (`chain-reviewed`).
 */
export const ChainAssignConfirm = ({
    preview,
}: {
    preview: ChainAliasPreview & { target: ChainRef };
}) => {
    const { source, target } = preview;
    const moving = preview.links - preview.merged;

    return (
        <div
            class="flex flex-col gap-4"
            hx-on:chain-reviewed="this.closest('dialog').close()"
        >
            <h3 class="break-words text-base font-semibold">
                Assign{" "}
                <span class="font-mono" safe>
                    {source.code}
                </span>{" "}
                to <span safe>{target.name}</span>{" "}
                <span class="font-mono" safe>
                    ({target.code})
                </span>
                ?
            </h3>

            <ul class="list-disc space-y-1 pl-5 text-sm text-base-content/80">
                <li>
                    <span safe>{preview.links}</span>{" "}
                    {preview.links === 1 ? "link moves" : "links move"} to{" "}
                    <span class="font-mono" safe>
                        {target.code}
                    </span>
                    {preview.merged > 0 ? (
                        <>
                            {" "}
                            (<span safe>{moving}</span> re-pointed,{" "}
                            <span safe>{preview.merged}</span> merged into a{" "}
                            <span class="font-mono" safe>
                                {target.code}
                            </span>{" "}
                            link the market already has)
                        </>
                    ) : null}
                    .
                </li>
                <li>
                    The name is saved for{" "}
                    <span safe>
                        {preview.exchanges
                            .map(({ exchange }) => exchange.name)
                            .join(", ") || "no exchange yet"}
                    </span>
                    , so future syncs import{" "}
                    <span class="font-mono" safe>
                        {source.code}
                    </span>{" "}
                    as{" "}
                    <span class="font-mono" safe>
                        {target.code}
                    </span>{" "}
                    and only update its deposit and withdraw state.
                </li>
                <li>
                    <span class="font-mono" safe>
                        {source.code}
                    </span>{" "}
                    is removed from the chain list.
                </li>
            </ul>

            <div id="chain-assign-error" role="alert"></div>

            <form
                class="flex flex-wrap items-center justify-between gap-2 border-t border-base-300 pt-4"
                hx-post={`/chain-review/${source.id}/assign`}
                hx-swap="none"
                hx-indicator={INDICATOR}
                data-hx-disable="find button[type=submit]"
                {...{
                    "hx-status:422":
                        "target:#chain-assign-error swap:innerHTML",
                }}
                {...{ "hx-status:5xx": "swap:none" }}
            >
                <input
                    type="hidden"
                    name="targetChainId"
                    value={String(target.id)}
                />
                <button
                    type="button"
                    class="btn btn-sm min-h-11"
                    hx-get={`/chain-review/${source.id}/assign`}
                    hx-target={STEP_TARGET}
                    hx-swap="innerHTML"
                    hx-indicator={INDICATOR}
                >
                    Change chain
                </button>
                <div class="flex gap-2">
                    <button
                        type="button"
                        class="btn min-h-11"
                        hx-on:click="this.closest('dialog').close()"
                    >
                        Cancel
                    </button>
                    <button
                        type="submit"
                        class="btn btn-primary min-h-11"
                        data-autofocus
                    >
                        Assign
                    </button>
                </div>
            </form>
        </div>
    );
};
