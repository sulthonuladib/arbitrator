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

export function disabledAtFor(
    enabled: boolean,
    column?: pg.PgColumn,
): SQL | null {
    if (enabled) return null;

    return column ? sql`coalesce(${column}, now())` : sql`now()`;
}
