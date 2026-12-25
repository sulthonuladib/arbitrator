import { Elysia } from "elysia";

import { Opportunity } from "./opportunity";
import {
    opportunityListInputSchema,
    opportunityListOutputSchema,
    opportunitySyncInputSchema,
    opportunitySyncOutputSchema,
} from "./opportunity.schema";

export const opportunityRoutes = new Elysia({
    name: "opportunity",
    prefix: "/opportunity",
    tags: ["opportunity"],
})
    .get(
        "",
        {
            query: opportunityListInputSchema,
            response: { 200: opportunityListOutputSchema },
            detail: {
                summary: "List profitable opportunities, top N per route",
            },
        },
        async ({ query }) => await Opportunity.list(query),
    )
    .post(
        "/sync",
        {
            body: opportunitySyncInputSchema,
            response: { 200: opportunitySyncOutputSchema },
            detail: {
                summary: "Reconcile opportunities for started exchanges",
            },
        },
        async ({ body }) => await Opportunity.sync(body.exchangeIds),
    );
