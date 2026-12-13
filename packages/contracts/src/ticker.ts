import { type Static, Type as t } from "typebox";

/**
 * One coin's latest traded (or quoted) price on one exchange, in the
 * exchange's own quote currency (`exchange.baseCurrency`: USDT or IDR). The
 * price is per exchange ticker: a batched ticker such as `1000SATS` is sent as
 * quoted, and the receiver normalizes it to one token.
 */
export const tickerPriceSchema = t.Object({
    cmcId: t.Number(),
    price: t.Number(),
});
export type TickerPrice = Static<typeof tickerPriceSchema>;

/**
 * What a ticker worker sends to `Queues.tickerFor(exchange)`. Workers coalesce
 * pushes and flush at most once a second, carrying the coins whose price
 * changed since the last flush (plus, every 30 s, every price they hold, so a
 * steady price still reads as fresh), so one message holds many coins.
 */
export const tickerBatchSchema = t.Object({
    exchange: t.String(),
    /** Flush time, epoch milliseconds. */
    ts: t.Number(),
    prices: t.Array(tickerPriceSchema),
});
export type TickerBatchEvent = Static<typeof tickerBatchSchema>;
