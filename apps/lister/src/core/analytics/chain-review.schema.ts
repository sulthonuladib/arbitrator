import { t } from "elysia";
import type { Static } from "typebox";

import { paginationLimitMessage } from "../../common/pagination.schema";
import {
    isoDateTimeSchema,
    literalUnion,
    typedSchema,
} from "../../common/typebox";

/**
 * The chain review lists chains whose `reviewStatus` is `pending`: names an
 * exchange uses that the collector could not resolve to a known chain.
 */
export const chainReviewOrderByKeys = [
    "links",
    "coins",
    "code",
    "createdAt",
] as const;

export type ChainReviewOrderBy = (typeof chainReviewOrderByKeys)[number];

export type ChainReviewQuery = {
    page?: number;
    limit?: number;
    search?: string;
    exchangeId?: number;
    orderBy?: ChainReviewOrderBy;
    order?: "asc" | "desc";
};

export const chainReviewQuerySchema = typedSchema<ChainReviewQuery>(
    t.Object({
        page: t.Optional(t.Integer({ minimum: 1, default: 1 })),
        limit: t.Optional(
            t.Integer({
                minimum: -1,
                maximum: 100,
                default: 20,
                description: paginationLimitMessage,
            }),
        ),
        /** Matches the chain's code and name and the exchanges' own labels. */
        search: t.Optional(t.String({ default: "" })),
        /** Only chains this exchange uses. */
        exchangeId: t.Optional(t.Integer()),
        orderBy: t.Optional(
            literalUnion(chainReviewOrderByKeys, { default: "links" }),
        ),
        order: t.Optional(t.UnionEnum(["asc", "desc"], { default: "desc" })),
    }),
);

const chainRefSchema = t.Object({
    id: t.Integer(),
    name: t.String(),
    code: t.String(),
});

type ChainReviewRow = {
    id: number;
    code: string;
    name: string;
    /** Chain links on this chain, across every exchange. */
    links: number;
    /** Distinct coins listed on this chain. */
    coins: number;
    /** Each exchange using the chain, with its own spelling(s) of the name. */
    exchanges: Array<{
        id: number;
        name: string;
        slug: string;
        logo: string;
        labels: string[];
        links: number;
    }>;
    /**
     * The known chain that other exchanges list the most of the same
     * contracts on, when that covers at least half of this chain's coins: a
     * likely target for "Assign to".
     */
    suggestion: {
        chain: { id: number; name: string; code: string };
        sharedContracts: number;
    } | null;
    createdAt: Date;
};

export const chainReviewSchema = typedSchema<ChainReviewRow>(
    t.Object({
        id: t.Integer(),
        code: t.String(),
        name: t.String(),
        links: t.Integer(),
        coins: t.Integer(),
        exchanges: t.Array(
            t.Object({
                id: t.Integer(),
                name: t.String(),
                slug: t.String(),
                logo: t.String(),
                labels: t.Array(t.String()),
                links: t.Integer(),
            }),
        ),
        suggestion: t.Union([
            t.Object({
                chain: chainRefSchema,
                sharedContracts: t.Integer(),
            }),
            t.Null(),
        ]),
        createdAt: isoDateTimeSchema,
    }),
);

export type ChainReview = Static<typeof chainReviewSchema>;

export type ChainReviewList = {
    data: ChainReview[];
    meta: {
        items: number;
        pages: number;
        page: number;
        limit: number;
        from: number;
        to: number;
        hasNextPage: boolean;
        hasPreviousPage: boolean;
    };
};

export const chainReviewListSchema = typedSchema<ChainReviewList>(
    t.Object({
        data: t.Array(chainReviewSchema),
        meta: t.Object({
            items: t.Integer(),
            pages: t.Integer(),
            page: t.Integer(),
            limit: t.Integer(),
            from: t.Integer(),
            to: t.Integer(),
            hasNextPage: t.Boolean(),
            hasPreviousPage: t.Boolean(),
        }),
    }),
);
