import { UNMAPPED_CHAIN_CODE } from "@arbitrator/lister/constants";
import type { ChainAliasPreview, ChainSelect } from "@arbitrator/lister/types";
import { lister as listerClient } from "@arbitrator/sdk";
import { Elysia, redirect, status, t } from "elysia";

import { BaseLayout } from "../helpers/BaseLayout";
import { clientsPlugin } from "../plugins/clients";
import { htmx } from "../plugins/htmx";
import { apiErrorMessage } from "../utils";
import { ChainAliasList } from "../views/components/ChainAliasList";
import {
    ChainAssignConfirm,
    ChainAssignError,
    ChainAssignPicker,
    ChainCandidates,
} from "../views/components/ChainAssign";
import { PageHeading } from "../views/components/PageHeading";
import {
    ChainReviewPage,
    ChainReviewResults,
    chainReviewURL,
    loadChainAliases,
    loadChainReviews,
    parseChainReviewFilter,
    PendingCount,
} from "../views/pages/ChainReviewPage";

/**
 * Loose query: the browser sends strings and an empty select for "All".
 * `parseChainReviewFilter` normalises it.
 */
const chainReviewQuery = t.Object({
    page: t.Optional(t.String()),
    limit: t.Optional(t.String()),
    search: t.Optional(t.String()),
    exchangeId: t.Optional(t.String()),
    orderBy: t.Optional(t.String()),
    order: t.Optional(t.String()),
});

const chainParam = t.Object({ id: t.Integer() });

const HEADING = "Chain review";

type Lister = typeof listerClient;

/** How many candidates the picker shows per search. */
const CANDIDATE_LIMIT = 8;

/**
 * Known chains matching a search, by name or code: the targets an exchange's
 * name can be assigned to. Pending chains, the placeholder and the source
 * itself are never targets.
 */
async function knownChains(
    lister: Lister,
    sourceId: number,
    search: string,
): Promise<ChainSelect[]> {
    const query = { limit: 50, orderBy: "name", order: "asc" } as const;

    const [byName, byCode] = await Promise.all([
        lister.chain.get({ query: { ...query, search, searchBy: "name" } }),
        search
            ? lister.chain.get({
                  query: { ...query, search, searchBy: "code" },
              })
            : Promise.resolve({ data: null }),
    ]);

    const seen = new Set<number>();
    const results: ChainSelect[] = [];

    // Code matches first: someone typing ARB means the ARB chain.
    for (const chain of [
        ...(byCode.data?.data ?? []),
        ...(byName.data?.data ?? []),
    ]) {
        if (
            seen.has(chain.id) ||
            chain.id === sourceId ||
            chain.reviewStatus === "pending" ||
            chain.code.toUpperCase() === UNMAPPED_CHAIN_CODE
        )
            continue;

        seen.add(chain.id);
        results.push(chain);
    }

    return results.slice(0, CANDIDATE_LIMIT);
}

async function loadPreview(
    lister: Lister,
    sourceChainId: number,
    targetChainId?: number,
): Promise<ChainAliasPreview | null> {
    const { data } = await lister["chain-alias"].preview.get({
        query: { sourceChainId, targetChainId },
    });

    return data ?? null;
}

const loadFailed = (message: string) => (
    <div class="alert alert-error" role="alert">
        <span safe>{message}</span>
    </div>
);

export const ChainReviewController = new Elysia({
    name: "chain-review",
    tags: ["chain-review"],
})
    .use(clientsPlugin)
    .use(htmx())

    .get("/chain-review", { query: chainReviewQuery }, ({ query, hx }) => {
        const filter = parseChainReviewFilter(query);
        hx.pushURL(chainReviewURL("/chain-review", filter));

        if (!hx.isHTMX) {
            return (
                <BaseLayout title={`Arbitrator - ${HEADING}`} heading={HEADING}>
                    <ChainReviewPage {...filter} />
                </BaseLayout>
            );
        }

        return (
            <>
                <PageHeading heading={HEADING} oob />
                <title>{HEADING}</title>
                <ChainReviewPage {...filter} />
            </>
        );
    })

    .get(
        "/chain-review/list",
        { query: chainReviewQuery },
        async ({ query, hx }) => {
            const filter = parseChainReviewFilter(query);
            hx.pushURL(chainReviewURL("/chain-review", filter));

            if (!hx.isHTMX) {
                return redirect(chainReviewURL("/chain-review", filter));
            }

            const result = await loadChainReviews(filter);

            return (
                <>
                    <ChainReviewResults filter={filter} result={result} />
                    {result.data ? (
                        <hx-partial
                            hx-target="#chain-review-pending-count"
                            hx-swap="outerHTML"
                        >
                            <PendingCount count={result.data.meta.items} />
                        </hx-partial>
                    ) : (
                        ""
                    )}
                </>
            );
        },
    )

    .get("/chain-review/aliases", async ({ hx }) => {
        if (!hx.isHTMX) return redirect("/chain-review");

        const saved = await loadChainAliases();

        return <ChainAliasList aliases={saved.aliases} error={saved.error} />;
    })

    .delete(
        "/chain-review/aliases/:id",
        { params: chainParam },
        async ({ params, hx, lister }) => {
            const { data, error } = await lister["chain-alias"]({
                id: params.id,
            }).delete();

            if (error || !data) {
                hx.reswap("none");
                hx.triggerEvent({
                    "make-toast": {
                        level: "error",
                        message:
                            error?.status === 404
                                ? "That name was already forgotten. Reload the page."
                                : "Unable to forget the name. Try again.",
                    },
                });

                return status(error?.status === 404 ? 404 : 500, "");
            }

            hx.triggerEvent({
                "make-toast": {
                    level: "success",
                    message: `${data.exchange.name}'s ${data.label} is no longer saved.`,
                },
            });

            const saved = await loadChainAliases();

            return (
                <ChainAliasList aliases={saved.aliases} error={saved.error} />
            );
        },
    )

    // Step 1: pick the known chain the name means.
    .get(
        "/chain-review/:id/assign",
        { params: chainParam },
        async ({ params, hx, lister }) => {
            if (!hx.isHTMX) return redirect("/chain-review");

            const preview = await loadPreview(lister, params.id);

            if (!preview)
                return loadFailed(
                    "This chain is no longer waiting for review. Close this and refresh the list.",
                );

            // Candidates appear once the operator searches: an alphabetical
            // list of every chain is noise.
            return <ChainAssignPicker preview={preview} chains={[]} />;
        },
    )

    .get(
        "/chain-review/:id/assign/chains",
        {
            params: chainParam,
            query: t.Object({ search: t.Optional(t.String()) }),
        },
        async ({ params, query, hx, lister }) => {
            if (!hx.isHTMX) return redirect("/chain-review");

            const search = query.search?.trim() ?? "";

            return (
                <ChainCandidates
                    sourceId={params.id}
                    search={search}
                    chains={
                        search
                            ? await knownChains(lister, params.id, search)
                            : []
                    }
                />
            );
        },
    )

    // Step 2: show what assigning moves, then confirm.
    .get(
        "/chain-review/:id/assign/confirm",
        {
            params: chainParam,
            query: t.Object({ targetChainId: t.Integer() }),
        },
        async ({ params, query, hx, lister }) => {
            if (!hx.isHTMX) return redirect("/chain-review");

            const preview = await loadPreview(
                lister,
                params.id,
                query.targetChainId,
            );

            if (!preview?.target)
                return loadFailed(
                    "One of these chains no longer exists. Close this and refresh the list.",
                );

            return (
                <ChainAssignConfirm
                    preview={{ ...preview, target: preview.target }}
                />
            );
        },
    )

    .post(
        "/chain-review/:id/assign",
        {
            params: chainParam,
            body: t.Object({ targetChainId: t.Integer() }),
        },
        async ({ params, body, hx, lister }) => {
            const { data, error } = await lister["chain-alias"].post({
                sourceChainId: params.id,
                targetChainId: body.targetChainId,
            });

            if (error || !data) {
                if (error && error.status < 500) {
                    return status(
                        422,
                        <ChainAssignError
                            message={
                                apiErrorMessage(error) ??
                                "Unable to assign this chain. Choose another."
                            }
                        />,
                    );
                }

                hx.reswap("none");
                hx.triggerEvent({
                    "make-toast": {
                        level: "error",
                        message: "Unable to assign the chain. Try again.",
                    },
                });

                return status(500, "");
            }

            const target = data.aliases[0]?.chain.code ?? "the chain";
            const moved = data.moved + data.merged;

            hx.triggerEvent({
                "chain-reviewed": { target: "body" },
                "make-toast": {
                    level: "success",
                    message: `Assigned to ${target}: ${moved} ${moved === 1 ? "link" : "links"} moved. Future syncs import it as ${target}.`,
                },
            });

            return status("No Content");
        },
    )

    // "It is a network of its own": stop asking.
    .patch(
        "/chain-review/:id/keep",
        { params: chainParam },
        async ({ params, hx, lister }) => {
            const { data, error } = await lister
                .chain({ id: params.id })
                .patch({ reviewStatus: "approved" });

            if (error || !data) {
                hx.reswap("none");
                hx.triggerEvent({
                    "make-toast": {
                        level: "error",
                        message: "Unable to keep the chain. Try again.",
                    },
                });

                return status(error?.status === 404 ? 404 : 500, "");
            }

            hx.triggerEvent({
                "chain-reviewed": { target: "body" },
                "make-toast": {
                    level: "success",
                    message: `Kept ${data.code} as its own chain. It will not be asked again.`,
                },
            });

            return status("No Content");
        },
    );
