import { Elysia } from "elysia";

import { PriceGap } from "./price-gap";
import {
    priceGapListInputSchema,
    priceGapListOutputSchema,
    priceGapSyncInputSchema,
    priceGapSyncOutputSchema,
} from "./price-gap.schema";

/**
 * Maker signal legs. The sender's ticker orchestrator owns creation/deletion
 * (`sync` with its started exchanges); the receiver upserts last prices into
 * `ticker_price` directly; the UI's maker board reads `GET /price-gap`, which
 * joins the two.
 */
export const priceGapRoutes = new Elysia({
    name: "price-gap",
    prefix: "/price-gap",
    tags: ["price-gap"],
})
    .get(
        "",
        {
            query: priceGapListInputSchema,
            response: { 200: priceGapListOutputSchema },
            detail: {
                summary: "List positive last-price gaps (maker signals)",
            },
        },
        async ({ query }) => await PriceGap.list(query),
    )
    .post(
        "/sync",
        {
            body: priceGapSyncInputSchema,
            response: { 200: priceGapSyncOutputSchema },
            detail: {
                summary:
                    "Reconcile price-gap legs for started ticker exchanges",
            },
        },
        async ({ body }) => await PriceGap.sync(body.exchangeIds),
    );
