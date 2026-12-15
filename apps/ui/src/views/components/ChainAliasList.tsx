import type { ChainAlias } from "@arbitrator/lister/types";

import { dateFormatter, timeAgo } from "../../utils";
import { TrashIcon } from "./icons";

/**
 * Saved names: the swap unit for `GET /chain-review/aliases`. It refreshes
 * itself after every assign (`chain-reviewed`) through its own URL.
 */
export const ChainAliasList = ({
    aliases,
    error,
}: {
    aliases: ChainAlias[];
    error?: boolean;
}) => (
    <div
        id="chain-alias-list"
        hx-get="/chain-review/aliases"
        hx-trigger="chain-reviewed from:body"
        hx-swap="outerHTML"
    >
        {error ? (
            <div class="alert alert-error" role="alert">
                Unable to load saved names. Reload the page to try again.
            </div>
        ) : aliases.length === 0 ? (
            <p class="text-sm text-base-content/70">
                Nothing saved yet. Assigning a chain saves the exchange's name
                for it here.
            </p>
        ) : (
            <div class="overflow-x-auto w-full">
                <table class="table w-full [&_td]:px-2 [&_th]:px-2 sm:[&_td]:px-3 sm:[&_th]:px-3">
                    <thead>
                        <tr>
                            <th>Exchange</th>
                            <th>Their name</th>
                            <th>Imports as</th>
                            <th class="hidden md:table-cell">Saved</th>
                            <th class="w-12">
                                <span class="sr-only">Actions</span>
                            </th>
                        </tr>
                    </thead>
                    <tbody>
                        {aliases.map((alias) => (
                            <tr id={`chain-alias-${alias.id}`}>
                                <td class="whitespace-nowrap">
                                    <span class="flex items-center gap-2">
                                        <span class="avatar shrink-0">
                                            <span class="mask mask-circle size-5">
                                                {/* decorative: the name sits next to it */}
                                                <img
                                                    src={alias.exchange.logo}
                                                    alt=""
                                                    loading="lazy"
                                                />
                                            </span>
                                        </span>
                                        <span safe>{alias.exchange.name}</span>
                                    </span>
                                </td>
                                <td class="font-mono text-sm" safe>
                                    {alias.label}
                                </td>
                                <td>
                                    <span class="font-mono text-sm" safe>
                                        {alias.chain.code}
                                    </span>
                                    <span
                                        class="hidden text-sm text-base-content/60 sm:inline"
                                        safe
                                    >
                                        {` ${alias.chain.name}`}
                                    </span>
                                </td>
                                <td class="hidden whitespace-nowrap text-sm text-base-content/70 md:table-cell">
                                    <time
                                        datetime={alias.createdAt.toISOString()}
                                        title={dateFormatter.format(
                                            alias.createdAt,
                                        )}
                                        safe
                                    >
                                        {timeAgo(alias.createdAt)}
                                    </time>
                                </td>
                                <td class="text-right">
                                    <button
                                        type="button"
                                        class="btn btn-ghost btn-square btn-sm"
                                        aria-label={`Forget ${alias.exchange.name}'s ${alias.label}`}
                                        hx-delete={`/chain-review/aliases/${alias.id}`}
                                        hx-target="#chain-alias-list"
                                        hx-swap="outerHTML"
                                        hx-confirm={`${alias.exchange.name}'s ${alias.label} will no longer import as ${alias.chain.code}. Links already moved stay on ${alias.chain.code}. If ${alias.exchange.name} still uses ${alias.label}, the next sync adds it back to the review.`}
                                        data-confirm-title="Forget saved name?"
                                        data-confirm-label="Forget name"
                                    >
                                        <TrashIcon />
                                    </button>
                                </td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            </div>
        )}
    </div>
);
