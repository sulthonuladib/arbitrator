import { SIGNAL_SIZES } from "@arbitrator/contracts";
import { t } from "elysia";
import type { Static } from "typebox";

import { OPPORTUNITY_ROUTE_KEYS } from "./opportunity.constants";

export const opportunitySyncInputSchema = t.Object({
    exchangeIds: t.Array(t.Integer()),
});

export type OpportunitySyncInput = Static<typeof opportunitySyncInputSchema>;

export const opportunitySyncOutputSchema = t.Object({
    count: t.Integer(),
});

export type OpportunitySyncOutput = Static<typeof opportunitySyncOutputSchema>;

export const opportunityRouteSchema = t.UnionEnum(OPPORTUNITY_ROUTE_KEYS);

export const opportunitySignalExchangeSchema = t.Object({
    id: t.Integer(),
    name: t.String(),
    slug: t.String(),
    logo: t.String(),
    baseCurrency: t.UnionEnum(["usdt", "idr"]),
});

export type OpportunitySignalExchange = Static<
    typeof opportunitySignalExchangeSchema
>;

export const opportunitySignalCoinSchema = t.Object({
    id: t.Integer(),
    cmcId: t.Integer(),
    name: t.String(),
    symbol: t.String(),
    logo: t.String(),
});

export type OpportunitySignalCoin = Static<typeof opportunitySignalCoinSchema>;

export const opportunitySignalSchema = t.Object({
    cmcId: t.Integer(),
    route: opportunityRouteSchema,
    buyExchangeId: t.Integer(),
    sellExchangeId: t.Integer(),
    buyExchangeSymbol: t.String(),
    sellExchangeSymbol: t.String(),
    buyPrice: t.Number(),
    sellPrice: t.Number(),
    buyVolume: t.Number(),
    sellVolume: t.Number(),
    profitPercentage: t.Number(),
    profitVolume: t.Number(),
    buyExchange: opportunitySignalExchangeSchema,
    sellExchange: opportunitySignalExchangeSchema,
    coin: opportunitySignalCoinSchema,
});

export type OpportunitySignal = Static<typeof opportunitySignalSchema>;

/** The trade a list shows for every route: its best size, or one fixed size. */
export const opportunityVolumeInputSchema = t.Object({
    volume: t.UnionEnum(["best", ...SIGNAL_SIZES.map(String)], {
        default: "best",
    }),
    orderBy: t.UnionEnum(["profitPercentage", "profitVolume"], {
        default: "profitPercentage",
    }),
    route: t.Optional(
        t.Union([opportunityRouteSchema, t.Array(opportunityRouteSchema)]),
    ),
    /** Leave out trades that earn less than this many Rupiah. */
    minimumProfit: t.Optional(t.Integer({ minimum: 0, default: 0 })),
    limit: t.Optional(t.Integer({ minimum: 1, maximum: 100, default: 60 })),
});

export type OpportunityVolumeInput = Static<
    typeof opportunityVolumeInputSchema
>;

/** A signal at one volume: `buyVolume` is spent and `sellVolume` received. */
export const opportunityVolumeSignalSchema = t.Object({
    ...opportunitySignalSchema.properties,
    /** Profit in Rupiah at each of `sizes`; `null` when books are too thin. */
    profits: t.Array(t.Union([t.Number(), t.Null()])),
    /** Since when the gap has been open, in Unix ms. */
    openedAt: t.Number(),
});

export type OpportunityVolumeSignal = Static<
    typeof opportunityVolumeSignalSchema
>;

export const opportunityVolumeOutputSchema = t.Object({
    /** When the engine worked these out; `null` when it is not running. */
    computedAt: t.Union([t.Number(), t.Null()]),
    sizes: t.Array(t.Number()),
    signals: t.Array(opportunityVolumeSignalSchema),
});

export type OpportunityVolumeOutput = Static<
    typeof opportunityVolumeOutputSchema
>;

export const opportunityListInputSchema = t.Object({
    orderBy: t.UnionEnum(["profitPercentage", "profitVolume"], {
        default: "profitPercentage",
    }),
    order: t.UnionEnum(["asc", "desc"], { default: "desc" }),
    route: t.Optional(
        t.Union([opportunityRouteSchema, t.Array(opportunityRouteSchema)]),
    ),
    /** Leave out signals that earn less than this many Rupiah. */
    minimumProfit: t.Optional(t.Integer({ minimum: 0, default: 0 })),
    limit: t.Optional(t.Integer({ minimum: 1, maximum: 100, default: 60 })),
});

export type OpportunityListInput = Static<typeof opportunityListInputSchema>;

export const opportunityListOutputSchema = t.Array(opportunitySignalSchema);

export type OpportunityListOutput = Static<typeof opportunityListOutputSchema>;
