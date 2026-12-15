import * as pg from "drizzle-orm/pg-core";

import { addDefaultTimestampFields } from "../../utils/drizzle.util";
import { chain } from "../chain/chain.sql";
import { exchange } from "../exchange/exchange.sql";

/**
 * An operator's decision that an exchange's own chain name means a known
 * chain: Bybit's `ARBI` is `ARB`. Saved once from the chain review, then the
 * chain-metadata collector resolves that name to the chain on every import
 * instead of creating it again.
 *
 * Scoped to one exchange because the same name can mean different networks on
 * different venues.
 */
export const chainAlias = pg.pgTable(
    "chain_alias",
    {
        id: pg.integer().primaryKey().generatedAlwaysAsIdentity(),
        exchangeId: pg
            .integer()
            .notNull()
            .references(() => exchange.id, {
                onDelete: "cascade",
                onUpdate: "cascade",
            }),
        /** The exchange's chain code as the collector resolves it, upper-cased. */
        label: pg.varchar({ length: 255 }).notNull(),
        chainId: pg
            .integer()
            .notNull()
            .references(() => chain.id, {
                onDelete: "cascade",
                onUpdate: "cascade",
            }),
        ...addDefaultTimestampFields(),
    },
    (table) => [
        pg
            .uniqueIndex("chain_alias_exchange_label_key")
            .on(table.exchangeId, table.label),
    ],
);
