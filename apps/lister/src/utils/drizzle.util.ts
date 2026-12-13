import { sql, type SQL } from "drizzle-orm";
import * as pg from "drizzle-orm/pg-core";

export function addDefaultTimestampFields() {
    return {
        createdAt: pg.timestamp({ mode: "date" }).notNull().defaultNow(),
        updatedAt: pg
            .timestamp({ mode: "date" })
            .$onUpdate(() => new Date())
            .notNull()
            .defaultNow(),
    };
}

/**
 * Value for a `*DisabledAt` column written next to its boolean flag: null when
 * the flag is enabled, otherwise the moment it was first seen disabled. An
 * already-disabled row keeps its original timestamp, so repeated "disabled"
 * writes (collector re-scans) do not reset it.
 *
 * Uses the database clock, like `defaultNow()`, so the column is comparable
 * with `createdAt`/`updatedAt`.
 */
export function disabledAtFor(
    enabled: boolean,
    column?: pg.PgColumn,
): SQL | null {
    if (enabled) return null;

    return column ? sql`coalesce(${column}, now())` : sql`now()`;
}
