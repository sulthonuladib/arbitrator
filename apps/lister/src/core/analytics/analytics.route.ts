import { Elysia, status } from "elysia";

import {
    isPaginationLimitValid,
    paginationLimitMessage,
} from "../../common/pagination.schema";
import { Analytics } from "./analytics";
import {
    transferGapListSchema,
    transferGapQuerySchema,
    unpricedCoinListSchema,
    unpricedQuerySchema,
} from "./analytics.schema";

export const analyticsRoutes = new Elysia({
    name: "analytics",
    prefix: "/analytics",
    tags: ["analytics"],
})
    .get(
        "/transfer-gaps",
        {
            query: transferGapQuerySchema,
            response: { 200: transferGapListSchema },
            detail: {
                summary:
                    "Disabled or missing markets and chains that block transfer routes",
            },
        },
        async ({ query }) => {
            if (!isPaginationLimitValid(query.limit)) {
                throw status(422, { message: paginationLimitMessage });
            }

            return await Analytics.listTransferGaps(query);
        },
    )
    .get(
        "/unpriced-coins",
        {
            query: unpricedQuerySchema,
            response: { 200: unpricedCoinListSchema },
            detail: {
                summary:
                    "Streamed coins with no quote, no liquidity or only one side priced",
            },
        },
        async ({ query }) => {
            if (!isPaginationLimitValid(query.limit)) {
                throw status(422, { message: paginationLimitMessage });
            }

            return await Analytics.listUnpricedCoins(query);
        },
    );
