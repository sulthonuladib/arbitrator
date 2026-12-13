import * as pg from "drizzle-orm/pg-core";

import { cryptocurrency } from "../cryptocurrency/cryptocurrency.sql";
import { exchange } from "../exchange/exchange.sql";

/**
 * Maker signal legs: the same directed transferable legs as `opportunity`
 * (seeded by `PriceGap.sync` from the sender's ticker orchestrator). Legs only:
 * prices live once per (exchange, coin) in `ticker_price` and are joined in at
 * read time. Storing them on the leg made every price fan out to all of a
 * coin's legs on both sides, so concurrent receivers deadlocked on the shared
 * rows; with `ticker_price` a batch only touches its own exchange's rows.
 */
export const priceGap = pg.pgTable(
    "price_gap",
    {
        id: pg.integer().primaryKey().generatedAlwaysAsIdentity(),

        cmcId: pg
            .integer()
            .notNull()
            .references(() => cryptocurrency.cmcId),
        buyExchangeId: pg
            .integer()
            .notNull()
            .references(() => exchange.id, {
                onDelete: "cascade",
                onUpdate: "cascade",
            }),
        sellExchangeId: pg
            .integer()
            .notNull()
            .references(() => exchange.id, {
                onDelete: "cascade",
                onUpdate: "cascade",
            }),

        buyExchangeSymbol: pg.varchar({ length: 255 }).notNull().default(""),
        sellExchangeSymbol: pg.varchar({ length: 255 }).notNull().default(""),
    },
    (table) => [
        pg
            .uniqueIndex("price_gap_cmcId_buyExchangeId_sellExchangeId_idx")
            .on(table.cmcId, table.buyExchangeId, table.sellExchangeId),
    ],
);

/**
 * Latest last price per (exchange, coin), written by the receiver from ticker
 * batches. IDR, normalized per token (USDT -> IDR, batched tickers -> one
 * token). `updatedAt` is the worker's flush time of the batch that wrote it:
 * "last confirmed by the feed" (the publisher re-sends every price every
 * 30 s), so the board can drop a silent feed.
 */
export const tickerPrice = pg.pgTable(
    "ticker_price",
    {
        exchangeId: pg
            .integer()
            .notNull()
            .references(() => exchange.id, {
                onDelete: "cascade",
                onUpdate: "cascade",
            }),
        cmcId: pg
            .integer()
            .notNull()
            .references(() => cryptocurrency.cmcId),
        price: pg.doublePrecision().notNull(),
        updatedAt: pg.timestamp({ mode: "date" }).notNull(),
    },
    (table) => [pg.primaryKey({ columns: [table.exchangeId, table.cmcId] })],
);
