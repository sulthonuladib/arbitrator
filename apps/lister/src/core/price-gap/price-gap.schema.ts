import { t } from "elysia";
import type { Static } from "typebox";

import {
    opportunityRouteSchema,
    opportunitySignalCoinSchema,
    opportunitySignalExchangeSchema,
    opportunitySyncInputSchema,
    opportunitySyncOutputSchema,
} from "../opportunity/opportunity.schema";

/** Same contract as `opportunity.sync`: the ticker orchestrator's started set. */
export const priceGapSyncInputSchema = opportunitySyncInputSchema;
export const priceGapSyncOutputSchema = opportunitySyncOutputSchema;

export const priceGapSignalSchema = t.Object({
    id: t.Integer(),
    cmcId: t.Integer(),
    route: opportunityRouteSchema,
    buyExchangeId: t.Integer(),
    sellExchangeId: t.Integer(),
    buyExchangeSymbol: t.String(),
    sellExchangeSymbol: t.String(),
    /** Last price on each side, in IDR. */
    buyPrice: t.Number(),
    sellPrice: t.Number(),
    /** Epoch ms each side was last written. */
    buyUpdatedAt: t.Number(),
    sellUpdatedAt: t.Number(),
    gapPercentage: t.Number(),
    buyExchange: opportunitySignalExchangeSchema,
    sellExchange: opportunitySignalExchangeSchema,
    coin: opportunitySignalCoinSchema,
});
export type PriceGapSignal = Static<typeof priceGapSignalSchema>;

export const priceGapListInputSchema = t.Object({
    order: t.UnionEnum(["asc", "desc"], { default: "desc" }),
    route: t.Optional(
        t.Union([opportunityRouteSchema, t.Array(opportunityRouteSchema)]),
    ),
    /**
     * Drop a leg whose older side was written longer ago than this. Absent
     * means no age filter; the board sends its own.
     */
    maxAgeMs: t.Optional(t.Integer({ minimum: 1000 })),
    limit: t.Optional(t.Integer({ minimum: 1, maximum: 100, default: 60 })),
});
export type PriceGapListInput = Static<typeof priceGapListInputSchema>;

export const priceGapListOutputSchema = t.Array(priceGapSignalSchema);
