import { type Static, Type as t } from "typebox";

export const orderbookLevelSchema = t.Tuple([t.Number(), t.Number()]);

export const normalizedOrderbookSchema = t.Object({
    exchange: t.String(),
    cmcId: t.Number(),
    asks: t.Array(orderbookLevelSchema),
    bids: t.Array(orderbookLevelSchema),
});

export type NormalizedOrderbookEvent = Static<typeof normalizedOrderbookSchema>;
