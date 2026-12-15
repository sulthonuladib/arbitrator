import { Elysia, status } from "elysia";

import {
    isPaginationLimitValid,
    paginationLimitMessage,
} from "../../common/pagination.schema";
import { Analytics } from "./analytics";
import {
    transferGapListSchema,
    transferGapQuerySchema,
} from "./analytics.schema";
import { ChainReviews } from "./chain-review";
import {
    chainReviewListSchema,
    chainReviewQuerySchema,
} from "./chain-review.schema";

/**
 * Read-only reporting. Nothing here feeds the sender's transferability
 * read-model or the signal board.
 */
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
        "/chain-review",
        {
            query: chainReviewQuerySchema,
            response: { 200: chainReviewListSchema },
            detail: {
                summary:
                    "Chains waiting for review: exchange names the collector could not resolve",
            },
        },
        async ({ query }) => {
            if (!isPaginationLimitValid(query.limit)) {
                throw status(422, { message: paginationLimitMessage });
            }

            return await ChainReviews.list(query);
        },
    );
