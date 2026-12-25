import * as pg from "drizzle-orm/pg-core";

import { addDefaultTimestampFields } from "../../utils/drizzle.util";

/** Singleton row (`id = 1`) holding runtime settings. */
export const appSettings = pg.pgTable("app_settings", {
    id: pg.integer().primaryKey().default(1),
    minimumSearchVolume: pg.integer().notNull().default(2_000_000),
    disabledRoutingPairs: pg.jsonb().$type<string[]>().notNull().default([]),
    ...addDefaultTimestampFields(),
});
