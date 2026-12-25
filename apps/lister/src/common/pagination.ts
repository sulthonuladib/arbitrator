import {
    and,
    count,
    eq,
    getTableColumns,
    ilike,
    sql,
    type AnyColumn,
    type InferSelectModel,
    type SQL,
    type Table,
} from "drizzle-orm";
import type { PgTable } from "drizzle-orm/pg-core";

import { SortOrder } from "../core/utility/sqlsort";
import { database } from "../database/connection";
import type { PaginationMetadata } from "./pagination.schema";

/** Structural shape shared by every generated `list*` input schema. */
export type PaginationQuery = {
    page: number;
    limit: number;
    search: string;
    searchBy: string;
    order: "asc" | "desc";
    orderBy: string;
};

export type PaginationInput = Partial<PaginationQuery>;

export function withPaginationDefaults(
    input: PaginationInput,
    defaults?: Partial<PaginationQuery>,
): PaginationQuery {
    return {
        page: input.page ?? defaults?.page ?? 1,
        limit: input.limit ?? defaults?.limit ?? 10,
        search: input.search ?? defaults?.search ?? "",
        searchBy: input.searchBy ?? defaults?.searchBy ?? "id",
        orderBy: input.orderBy ?? defaults?.orderBy ?? "id",
        order: input.order ?? defaults?.order ?? "asc",
    };
}

export type PaginatedResult<T> = {
    data: T[];
    meta: PaginationMetadata;
};

/** Resolve a column by name from a Drizzle table, independent of the table type. */
function columnOf(table: Table, key: string): AnyColumn {
    const column = new Map(Object.entries(getTableColumns(table))).get(key);

    if (!column) {
        throw new Error(`Unknown column "${key}"`);
    }

    return column;
}

export function defaultSearchCondition(
    table: Table,
    searchBy: string,
    search: string,
): SQL | undefined {
    if (!search) {
        return undefined;
    }

    const column = columnOf(table, searchBy);
    // Drizzle reports numbers as e.g. `"number int32"` and enums as
    // `"string enum"`, so only the leading token is the type family.
    const [family] = String(column.dataType).split(" ");
    const pattern = `%${search.toLowerCase()}%`;

    if (family === "boolean") {
        return eq(column, ["true", "1"].includes(search.toLowerCase()));
    }

    if (family === "string" && !String(column.dataType).includes("enum")) {
        return ilike(column, pattern);
    }

    return ilike(sql`cast(${column} as text)`, pattern);
}

export async function paginate<TTable extends PgTable>(options: {
    table: TTable;
    input: PaginationInput;
    /** Extra condition ANDed with the default search condition. */
    condition?: SQL;
}): Promise<PaginatedResult<InferSelectModel<TTable>>> {
    const { table } = options;
    const input = withPaginationDefaults(options.input);

    const searchCondition = defaultSearchCondition(
        table,
        input.searchBy,
        input.search,
    );

    const where = and(options.condition, searchCondition);

    // SAFETY: every table here is a Postgres table; narrow for the query only.
    const source = table as PgTable;

    const items = await database
        .select({ count: count() })
        .from(source)
        .where(where)
        .then((result) => result.at(0)?.count ?? 0);

    const isAll = input.limit === -1;
    const limit = isAll ? items : input.limit;
    const offset = isAll ? 0 : (input.page - 1) * input.limit;
    const pages = isAll ? 1 : Math.ceil(items / input.limit);

    const orderBy = columnOf(table, input.orderBy);

    // SAFETY: `select()` from `source` (which is `table`) returns that table's
    // rows; the cast only re-attaches the generic row type lost above.
    const data = (await database
        .select()
        .from(source)
        .where(where)
        .orderBy(SortOrder(input.order, orderBy))
        .limit(limit)
        .offset(offset)) as InferSelectModel<TTable>[];

    return {
        data,
        meta: {
            items,
            pages,
            page: input.page,
            limit: input.limit,
            from: items === 0 ? 0 : offset + 1,
            to: isAll ? items : Math.min(offset + input.limit, items),
            hasNextPage: input.page < pages,
            hasPreviousPage: input.page > 1,
            search: input.search,
            searchBy: input.searchBy,
            order: input.order,
            orderBy: input.orderBy,
        },
    };
}
