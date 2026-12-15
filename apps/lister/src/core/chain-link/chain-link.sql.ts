import * as pg from "drizzle-orm/pg-core";

import { addDefaultTimestampFields } from "../../utils/drizzle.util";
import { chain } from "../chain/chain.sql";
import { market } from "../market/market.sql";

export const chainLink = pg.pgTable("chain_link", {
    id: pg.integer().primaryKey().generatedAlwaysAsIdentity(),
    marketId: pg
        .integer()
        .notNull()
        .references(() => market.id, {
            onDelete: "cascade",
            onUpdate: "cascade",
        }),
    chainId: pg
        .integer()
        .notNull()
        .references(() => chain.id, {
            onDelete: "cascade",
            onUpdate: "cascade",
        }),
    withdrawEnabled: pg.boolean().notNull().default(true),
    depositEnabled: pg.boolean().notNull().default(true),
    /** Exchange's own network label(s) for this chain, e.g. `TRC20` or `BTC, SEGWITBTC`. */
    network: pg.text(),
    /** Token contract the exchange reports on this network, when it reports one. */
    contract: pg.text(),
    /**
     * When the matching flag last went from enabled to disabled; null while
     * enabled. Maintained by the repository, never written by clients.
     */
    withdrawDisabledAt: pg.timestamp({ mode: "date" }),
    depositDisabledAt: pg.timestamp({ mode: "date" }),
    ...addDefaultTimestampFields(),
});
