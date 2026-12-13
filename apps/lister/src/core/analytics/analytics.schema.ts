import { t } from "elysia";
import type { Static } from "typebox";

import { paginationLimitMessage } from "../../common/pagination.schema";
import {
    isoDateTimeSchema,
    literalUnion,
    typedSchema,
} from "../../common/typebox";

/**
 * Why a (coin, exchange, chain) combination cannot take part in a transfer
 * route:
 *
 * - `chain-disabled`: a chain link with deposit and/or withdraw off. Reported
 *   per chain, even when the same market has other chains that still work.
 * - `trade-disabled`: a market with trading off.
 * - `no-chain`: a market with no chain linked at all.
 * - `no-market`: a coin that is not listed on any exchange.
 */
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
