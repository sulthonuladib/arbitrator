import { t } from "elysia";
import type { Static } from "typebox";

import { paginationLimitMessage } from "../../common/pagination.schema";
import {
    isoDateTimeSchema,
    literalUnion,
    typedSchema,
} from "../../common/typebox";

export const transferGapIssues = [
    "chain-disabled",
    "trade-disabled",
    "no-chain",
    "no-market",
] as const;

export type TransferGapIssue = (typeof transferGapIssues)[number];

/** Sortable keys. Timestamps sort nulls last in both directions. */
export const transferGapOrderByKeys = [
    "disabledAt",
    "depositDisabledAt",
    "withdrawDisabledAt",
    "tradeDisabledAt",
    "createdAt",
    "cryptocurrency",
    "exchange",
    "chain",
    "issue",
] as const;

export type TransferGapOrderBy = (typeof transferGapOrderByKeys)[number];

export type TransferGapQuery = {
    page?: number;
    limit?: number;
    search?: string;
    issue?: TransferGapIssue[];
    exchangeId?: number;
    chainId?: number;
    orderBy?: TransferGapOrderBy;
    order?: "asc" | "desc";
};

export const transferGapQuerySchema = typedSchema<TransferGapQuery>(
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
        /** Matches coin name/symbol, exchange name/symbol and chain name/code. */
        search: t.Optional(t.String({ default: "" })),
        /** Issue kinds to include; omitted or empty means every kind. */
        issue: t.Optional(t.Array(literalUnion(transferGapIssues))),
        exchangeId: t.Optional(t.Integer()),
        chainId: t.Optional(t.Integer()),
        orderBy: t.Optional(
            literalUnion(transferGapOrderByKeys, { default: "disabledAt" }),
        ),
        order: t.Optional(t.UnionEnum(["asc", "desc"], { default: "desc" })),
    }),
);

/** Dates leave the handler as `Date` and go on the wire as ISO strings. */
const nullableDate = t.Union([isoDateTimeSchema, t.Null()]);

type TransferGapRow = {
    /** Stable row id: `<issue>:<id of the reported record>`. */
    id: string;
    issue: TransferGapIssue;
    cryptocurrency: {
        id: number;
        name: string;
        symbol: string;
        slug: string;
        logo: string;
        cmcId: number;
    };
    exchange: { id: number; name: string; slug: string; logo: string } | null;
    chain: { id: number; name: string; code: string } | null;
    marketId: number | null;
    chainLinkId: number | null;
    exchangeSymbol: string | null;
    tradeEnabled: boolean | null;
    depositEnabled: boolean | null;
    withdrawEnabled: boolean | null;
    tradeDisabledAt: Date | null;
    depositDisabledAt: Date | null;
    withdrawDisabledAt: Date | null;
    /** Most recent disable relevant to the issue; null for missing records. */
    disabledAt: Date | null;
    /** When the reported record (chain link, market or coin) was created. */
    createdAt: Date;
};

export const transferGapSchema = typedSchema<TransferGapRow>(
    t.Object({
        id: t.String(),
        issue: literalUnion(transferGapIssues),
        cryptocurrency: t.Object({
            id: t.Integer(),
            name: t.String(),
            symbol: t.String(),
            slug: t.String(),
            logo: t.String(),
            cmcId: t.Integer(),
        }),
        exchange: t.Union([
            t.Object({
                id: t.Integer(),
                name: t.String(),
                slug: t.String(),
                logo: t.String(),
            }),
            t.Null(),
        ]),
        chain: t.Union([
            t.Object({ id: t.Integer(), name: t.String(), code: t.String() }),
            t.Null(),
        ]),
        marketId: t.Union([t.Integer(), t.Null()]),
        chainLinkId: t.Union([t.Integer(), t.Null()]),
        exchangeSymbol: t.Union([t.String(), t.Null()]),
        tradeEnabled: t.Union([t.Boolean(), t.Null()]),
        depositEnabled: t.Union([t.Boolean(), t.Null()]),
        withdrawEnabled: t.Union([t.Boolean(), t.Null()]),
        tradeDisabledAt: nullableDate,
        depositDisabledAt: nullableDate,
        withdrawDisabledAt: nullableDate,
        disabledAt: nullableDate,
        createdAt: isoDateTimeSchema,
    }),
);

export type TransferGap = Static<typeof transferGapSchema>;

export type TransferGapList = {
    data: TransferGap[];
    /** Rows per issue under the current search/exchange/chain filters. */
    counts: Record<TransferGapIssue, number>;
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

export const transferGapListSchema = typedSchema<TransferGapList>(
    t.Object({
        data: t.Array(transferGapSchema),
        counts: t.Object({
            "chain-disabled": t.Integer(),
            "trade-disabled": t.Integer(),
            "no-chain": t.Integer(),
            "no-market": t.Integer(),
        }),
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

/* -------------------------------------------------------------------------- */
/* Unpriced coins                                                              */
/* -------------------------------------------------------------------------- */

/** Why a streamed (exchange, coin) pair has no usable price. */
export const unpricedStates = [
    "no-message",
    "no-liquidity",
    "one-sided",
] as const;

export type UnpricedState = (typeof unpricedStates)[number];

export const unpricedOrderByKeys = [
    "cryptocurrency",
    "exchange",
    "exchangeSymbol",
    "state",
] as const;

export type UnpricedOrderBy = (typeof unpricedOrderByKeys)[number];

export type UnpricedQuery = {
    /** Started exchanges whose desired subscriptions should be checked. */
    exchangeIds?: number[];
    page?: number;
    limit?: number;
    search?: string;
    state?: UnpricedState[];
    exchangeId?: number;
    orderBy?: UnpricedOrderBy;
    order?: "asc" | "desc";
};

export const unpricedQuerySchema = typedSchema<UnpricedQuery>(
    t.Object({
        /** Started exchange ids; fewer than two means nothing is streamed. */
        exchangeIds: t.Optional(t.Array(t.Integer())),
        page: t.Optional(t.Integer({ minimum: 1, default: 1 })),
        limit: t.Optional(
            t.Integer({
                minimum: -1,
                maximum: 100,
                default: 20,
                description: paginationLimitMessage,
            }),
        ),
        /** Matches coin name/symbol/slug, exchange name/slug and symbol. */
        search: t.Optional(t.String({ default: "" })),
        /** States to include; omitted or empty means every state. */
        state: t.Optional(t.Array(literalUnion(unpricedStates))),
        exchangeId: t.Optional(t.Integer()),
        orderBy: t.Optional(
            literalUnion(unpricedOrderByKeys, { default: "cryptocurrency" }),
        ),
        order: t.Optional(t.UnionEnum(["asc", "desc"], { default: "asc" })),
    }),
);

type UnpricedCoinRow = {
    /** Stable row id: `<exchangeId>:<cmcId>`. */
    id: string;
    state: UnpricedState;
    cryptocurrency: {
        id: number;
        name: string;
        symbol: string;
        slug: string;
        logo: string;
        cmcId: number;
    };
    exchange: { id: number; name: string; slug: string; logo: string };
    exchangeSymbol: string;
    /** Null when no quote has been written yet (`no-message`). */
    buyPrice: number | null;
    sellPrice: number | null;
    buyVolume: number | null;
    sellVolume: number | null;
};

export const unpricedCoinSchema = typedSchema<UnpricedCoinRow>(
    t.Object({
        id: t.String(),
        state: literalUnion(unpricedStates),
        cryptocurrency: t.Object({
            id: t.Integer(),
            name: t.String(),
            symbol: t.String(),
            slug: t.String(),
            logo: t.String(),
            cmcId: t.Integer(),
        }),
        exchange: t.Object({
            id: t.Integer(),
            name: t.String(),
            slug: t.String(),
            logo: t.String(),
        }),
        exchangeSymbol: t.String(),
        buyPrice: t.Union([t.Number(), t.Null()]),
        sellPrice: t.Union([t.Number(), t.Null()]),
        buyVolume: t.Union([t.Number(), t.Null()]),
        sellVolume: t.Union([t.Number(), t.Null()]),
    }),
);

export type UnpricedCoin = Static<typeof unpricedCoinSchema>;

export type UnpricedCoinList = {
    data: UnpricedCoin[];
    /** Rows per state under the current search/exchange filters. */
    counts: Record<UnpricedState, number>;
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

export const unpricedCoinListSchema = typedSchema<UnpricedCoinList>(
    t.Object({
        data: t.Array(unpricedCoinSchema),
        counts: t.Object({
            "no-message": t.Integer(),
            "no-liquidity": t.Integer(),
            "one-sided": t.Integer(),
        }),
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
