import * as pg from "drizzle-orm/pg-core";

import { addDefaultTimestampFields } from "../../utils/drizzle.util";

/**
 * Whether a person still has to look at a chain:
 *
 * - `known`: a network the system recognises (the collector's canonical
 *   aliases, or a chain someone created by hand).
 * - `pending`: the collector met an exchange chain name it could not resolve
 *   and created the chain from that name. It waits in the chain review to be
 *   assigned to a known chain (a naming difference) or kept.
 * - `approved`: someone reviewed it and kept it as its own network. The
 *   collector never moves an approved chain back to `pending`.
 */
export const chainReviewStatus = pg.pgEnum("chain_review_status", [
    "known",
    "pending",
    "approved",
]);

export const chain = pg.pgTable("chain", {
    id: pg.integer().primaryKey().generatedAlwaysAsIdentity(),
    name: pg.varchar({ length: 255 }).notNull(),
    code: pg.varchar({ length: 255 }).notNull().unique(),
    reviewStatus: chainReviewStatus().notNull().default("known"),
    ...addDefaultTimestampFields(),
});
