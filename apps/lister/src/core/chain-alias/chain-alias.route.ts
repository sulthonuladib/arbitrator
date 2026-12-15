import { Elysia, t } from "elysia";

import { messageSchema } from "../../common/http.schema";
import { eventsPlugin } from "../../plugins/events";
import { ChainAliases } from "./chain-alias";
import {
    chainAliasApplyBodySchema,
    chainAliasApplySchema,
    chainAliasListQuerySchema,
    chainAliasPreviewQuerySchema,
    chainAliasPreviewSchema,
    chainAliasSchema,
} from "./chain-alias.schema";

/**
 * Operator mappings from an exchange's own chain name to a known chain. The
 * chain review writes them; the chain-metadata collector reads them on every
 * import.
 */
export const chainAliasRoutes = new Elysia({
    name: "chain-alias",
    prefix: "/chain-alias",
    tags: ["chain-alias"],
})
    .use(eventsPlugin)
    .get(
        "",
        {
            query: chainAliasListQuerySchema,
            response: { 200: t.Array(chainAliasSchema) },
            detail: { summary: "List saved chain mappings" },
        },
        async ({ query }) => await ChainAliases.list(query),
    )
    .get(
        "/preview",
        {
            query: chainAliasPreviewQuerySchema,
            response: { 200: chainAliasPreviewSchema, 404: messageSchema },
            detail: {
                summary:
                    "What assigning a chain would move, with suggested targets",
            },
        },
        async ({ query, set }) => {
            const outcome = await ChainAliases.preview(query);

            if (!outcome.ok) {
                set.status = outcome.status;

                return { message: outcome.message };
            }

            return outcome.value;
        },
    )
    .post(
        "",
        {
            body: chainAliasApplyBodySchema,
            response: {
                200: chainAliasApplySchema,
                404: messageSchema,
                422: messageSchema,
            },
            detail: {
                summary:
                    "Assign a chain to another chain: save the name per exchange and move its links",
            },
        },
        async ({ body, events, set }) => {
            const outcome = await ChainAliases.apply(body);

            if (!outcome.ok) {
                set.status = outcome.status;

                return { message: outcome.message };
            }

            const { marketIds, exchangeIds, ...result } = outcome.value;

            if (marketIds.length > 0) {
                void events.publishMetadataChanged({
                    entity: "chain_link",
                    action: "updated",
                    exchangeIds,
                    chainIds: [body.sourceChainId, body.targetChainId],
                    marketIds,
                });
            }

            if (result.sourceChainDeleted) {
                void events.publishMetadataChanged({
                    entity: "chain",
                    action: "deleted",
                    chainIds: [body.sourceChainId],
                });
            }

            return result;
        },
    )
    .delete(
        "/:id",
        {
            params: t.Object({ id: t.Numeric() }),
            response: { 200: chainAliasSchema, 404: messageSchema },
            detail: { summary: "Forget a saved chain mapping" },
        },
        async ({ params, set }) => {
            const removed = await ChainAliases.remove(params.id);

            if (!removed) {
                set.status = 404;

                return { message: "chain alias not found" };
            }

            return removed;
        },
    );
