import { sql, type SQL } from "drizzle-orm";

import { database } from "../../database/connection";
import { chainLink } from "../chain-link/chain-link.sql";
import { chain } from "../chain/chain.sql";
import { cryptocurrency } from "../cryptocurrency/cryptocurrency.sql";
import { exchange } from "../exchange/exchange.sql";
import { market } from "../market/market.sql";
import {
    transferGapIssues,
    type TransferGap,
    type TransferGapIssue,
    type TransferGapList,
    type TransferGapOrderBy,
    type TransferGapQuery,
} from "./analytics.schema";

/** Flat row of the `gaps` CTE, as Postgres returns it. */
type GapRow = {
    id: string;
    issue: TransferGapIssue;
    cryptocurrencyId: number;
    cryptocurrencyName: string;
    cryptocurrencySymbol: string;
    cryptocurrencySlug: string;
    cryptocurrencyLogo: string;
    cmcId: number;
    exchangeId: number | null;
    exchangeName: string | null;
    exchangeSlug: string | null;
    exchangeLogo: string | null;
    chainId: number | null;
    chainName: string | null;
    chainCode: string | null;
    marketId: number | null;
    chainLinkId: number | null;
    exchangeSymbol: string | null;
    tradeEnabled: boolean | null;
    depositEnabled: boolean | null;
    withdrawEnabled: boolean | null;
    tradeDisabledAt: Date | null;
    depositDisabledAt: Date | null;
    withdrawDisabledAt: Date | null;
    disabledAt: Date | null;
    createdAt: Date;
};

/**
 * Every transfer gap, one row per reported record. The four branches are
 * independent: a market with trading off *and* a disabled chain shows up once
 * per issue, so each issue can be filtered and sorted on its own.
 *
 * Column names are camelCase on purpose: the outer query and `toGap` read them
 * back verbatim.
 */
const gapsCte = sql`
    select
        'chain-disabled:' || ${chainLink.id} as "id",
        'chain-disabled' as "issue",
        ${cryptocurrency.id} as "cryptocurrencyId",
        ${cryptocurrency.name} as "cryptocurrencyName",
        ${cryptocurrency.symbol} as "cryptocurrencySymbol",
        ${cryptocurrency.slug} as "cryptocurrencySlug",
        ${cryptocurrency.logo} as "cryptocurrencyLogo",
        ${cryptocurrency.cmcId} as "cmcId",
        ${exchange.id} as "exchangeId",
        ${exchange.name} as "exchangeName",
        ${exchange.slug} as "exchangeSlug",
        ${exchange.logo} as "exchangeLogo",
        ${chain.id} as "chainId",
        ${chain.name} as "chainName",
        ${chain.code} as "chainCode",
        ${market.id} as "marketId",
        ${chainLink.id} as "chainLinkId",
        ${market.exchangeSymbol} as "exchangeSymbol",
        ${market.tradeEnabled} as "tradeEnabled",
        ${chainLink.depositEnabled} as "depositEnabled",
        ${chainLink.withdrawEnabled} as "withdrawEnabled",
        ${market.tradeDisabledAt} as "tradeDisabledAt",
        ${chainLink.depositDisabledAt} as "depositDisabledAt",
        ${chainLink.withdrawDisabledAt} as "withdrawDisabledAt",
        greatest(${chainLink.depositDisabledAt}, ${chainLink.withdrawDisabledAt}) as "disabledAt",
        ${chainLink.createdAt} as "createdAt"
    from ${chainLink}
    join ${market} on ${market.id} = ${chainLink.marketId}
    join ${exchange} on ${exchange.id} = ${market.exchangeId}
    join ${cryptocurrency} on ${cryptocurrency.id} = ${market.cryptocurrencyId}
    join ${chain} on ${chain.id} = ${chainLink.chainId}
    where not ${chainLink.depositEnabled} or not ${chainLink.withdrawEnabled}

    union all

    select
        'trade-disabled:' || ${market.id},
        'trade-disabled',
        ${cryptocurrency.id},
        ${cryptocurrency.name},
        ${cryptocurrency.symbol},
        ${cryptocurrency.slug},
        ${cryptocurrency.logo},
        ${cryptocurrency.cmcId},
        ${exchange.id},
        ${exchange.name},
        ${exchange.slug},
        ${exchange.logo},
        null::integer,
        null::varchar,
        null::varchar,
        ${market.id},
        null::integer,
        ${market.exchangeSymbol},
        ${market.tradeEnabled},
        null::boolean,
        null::boolean,
        ${market.tradeDisabledAt},
        null::timestamp,
        null::timestamp,
        ${market.tradeDisabledAt},
        ${market.createdAt}
    from ${market}
    join ${exchange} on ${exchange.id} = ${market.exchangeId}
    join ${cryptocurrency} on ${cryptocurrency.id} = ${market.cryptocurrencyId}
    where not ${market.tradeEnabled}

    union all

    select
        'no-chain:' || ${market.id},
        'no-chain',
        ${cryptocurrency.id},
        ${cryptocurrency.name},
        ${cryptocurrency.symbol},
        ${cryptocurrency.slug},
        ${cryptocurrency.logo},
        ${cryptocurrency.cmcId},
        ${exchange.id},
        ${exchange.name},
        ${exchange.slug},
        ${exchange.logo},
        null::integer,
        null::varchar,
        null::varchar,
        ${market.id},
        null::integer,
        ${market.exchangeSymbol},
        ${market.tradeEnabled},
        null::boolean,
        null::boolean,
        ${market.tradeDisabledAt},
        null::timestamp,
        null::timestamp,
        null::timestamp,
        ${market.createdAt}
    from ${market}
    join ${exchange} on ${exchange.id} = ${market.exchangeId}
    join ${cryptocurrency} on ${cryptocurrency.id} = ${market.cryptocurrencyId}
    where not exists (
        select 1 from ${chainLink} where ${chainLink.marketId} = ${market.id}
    )

    union all

    select
        'no-market:' || ${cryptocurrency.id},
        'no-market',
        ${cryptocurrency.id},
        ${cryptocurrency.name},
        ${cryptocurrency.symbol},
        ${cryptocurrency.slug},
        ${cryptocurrency.logo},
        ${cryptocurrency.cmcId},
        null::integer,
        null::varchar,
        null::varchar,
        null::varchar,
        null::integer,
        null::varchar,
        null::varchar,
        null::integer,
        null::integer,
        null::varchar,
        null::boolean,
        null::boolean,
        null::boolean,
        null::timestamp,
        null::timestamp,
        null::timestamp,
        null::timestamp,
        ${cryptocurrency.createdAt}
    from ${cryptocurrency}
    where not exists (
        select 1 from ${market} where ${market.cryptocurrencyId} = ${cryptocurrency.id}
    )
`;

/** Fixed expressions per sort key: the key never reaches SQL as text. */
const ORDER_EXPRESSIONS: Record<TransferGapOrderBy, SQL> = {
    disabledAt: sql`"disabledAt"`,
    depositDisabledAt: sql`"depositDisabledAt"`,
    withdrawDisabledAt: sql`"withdrawDisabledAt"`,
    tradeDisabledAt: sql`"tradeDisabledAt"`,
    createdAt: sql`"createdAt"`,
    cryptocurrency: sql`lower("cryptocurrencyName")`,
    exchange: sql`lower("exchangeName")`,
    chain: sql`lower("chainName")`,
    issue: sql`"issue"`,
};

function filterConditions(query: TransferGapQuery): SQL[] {
    const conditions: SQL[] = [];

    const search = query.search?.trim();

    if (search) {
        const pattern = `%${search}%`;
        conditions.push(sql`(
            "cryptocurrencyName" ilike ${pattern}
            or "cryptocurrencySymbol" ilike ${pattern}
            or "exchangeName" ilike ${pattern}
            or "exchangeSymbol" ilike ${pattern}
            or "chainName" ilike ${pattern}
            or "chainCode" ilike ${pattern}
        )`);
    }

    if (query.exchangeId !== undefined) {
        conditions.push(sql`"exchangeId" = ${query.exchangeId}`);
    }

    if (query.chainId !== undefined) {
        conditions.push(sql`"chainId" = ${query.chainId}`);
    }

    return conditions;
}

function whereClause(conditions: SQL[]): SQL {
    return conditions.length > 0
        ? sql`where ${sql.join(conditions, sql` and `)}`
        : sql``;
}

function toGap(row: GapRow): TransferGap {
    return {
        id: row.id,
        issue: row.issue,
        cryptocurrency: {
            id: row.cryptocurrencyId,
            name: row.cryptocurrencyName,
            symbol: row.cryptocurrencySymbol,
            slug: row.cryptocurrencySlug,
            logo: row.cryptocurrencyLogo,
            cmcId: row.cmcId,
        },
        exchange:
            row.exchangeId === null
                ? null
                : {
                      id: row.exchangeId,
                      name: row.exchangeName ?? "",
                      slug: row.exchangeSlug ?? "",
                      logo: row.exchangeLogo ?? "",
                  },
        chain:
            row.chainId === null
                ? null
                : {
                      id: row.chainId,
                      name: row.chainName ?? "",
                      code: row.chainCode ?? "",
                  },
        marketId: row.marketId,
        chainLinkId: row.chainLinkId,
        exchangeSymbol: row.exchangeSymbol,
        tradeEnabled: row.tradeEnabled,
        depositEnabled: row.depositEnabled,
        withdrawEnabled: row.withdrawEnabled,
        tradeDisabledAt: toDate(row.tradeDisabledAt),
        depositDisabledAt: toDate(row.depositDisabledAt),
        withdrawDisabledAt: toDate(row.withdrawDisabledAt),
        disabledAt: toDate(row.disabledAt),
        createdAt: toDate(row.createdAt) ?? new Date(0),
    };
}

/** Raw `execute` bypasses drizzle's column mapping, so normalise here. */
function toDate(value: Date | string | null): Date | null {
    if (value === null) return null;

    return value instanceof Date ? value : new Date(value);
}

export namespace Analytics {
    /**
     * Everything that keeps a coin, exchange or chain out of the transfer
     * routes because it is disabled or missing. Read-only: it does not feed the
     * sender's transferability model or any signal.
     */
    export async function listTransferGaps(
        query: TransferGapQuery,
    ): Promise<TransferGapList> {
        const page = query.page ?? 1;
        const limit = query.limit ?? 20;
        const orderBy = query.orderBy ?? "disabledAt";
        const direction = query.order === "asc" ? sql`asc` : sql`desc`;
        const issues = query.issue?.length ? query.issue : undefined;

        const shared = filterConditions(query);

        const listConditions = issues
            ? [
                  ...shared,
                  sql`"issue" in (${sql.join(
                      issues.map((issue) => sql`${issue}`),
                      sql`, `,
                  )})`,
              ]
            : shared;

        const isAll = limit === -1;
        const offset = isAll ? 0 : (page - 1) * limit;
        const pagination = isAll ? sql`` : sql`limit ${limit} offset ${offset}`;

        const [rows, countRows] = await Promise.all([
            database.execute<GapRow>(sql`
                with gaps as (${gapsCte})
                select * from gaps
                ${whereClause(listConditions)}
                order by ${ORDER_EXPRESSIONS[orderBy]} ${direction} nulls last,
                    lower("cryptocurrencyName") asc,
                    lower("exchangeName") asc nulls first,
                    lower("chainName") asc nulls first,
                    "id" asc
                ${pagination}
            `),
            database.execute<{
                issue: TransferGapIssue;
                count: number | string;
            }>(sql`
                with gaps as (${gapsCte})
                select "issue", count(*) as "count"
                from gaps
                ${whereClause(shared)}
                group by "issue"
            `),
        ]);

        // SAFETY: `fromEntries` loses the key type; the keys are exactly
        // `transferGapIssues`, every `TransferGapIssue` once.
        const counts = Object.fromEntries(
            transferGapIssues.map((issue) => [issue, 0]),
        ) as Record<TransferGapIssue, number>;

        for (const row of countRows) {
            counts[row.issue] = Number(row.count);
        }

        // The counts share every filter but the issue one, so the list total
        // is the sum over the selected issues: no second count query.
        const selected: readonly TransferGapIssue[] =
            issues ?? transferGapIssues;

        const total = selected.reduce<number>(
            (sum, issue) => sum + counts[issue],
            0,
        );

        const pages = isAll ? 1 : Math.ceil(total / limit);

        return {
            data: rows.map(toGap),
            counts,
            meta: {
                items: total,
                pages,
                page,
                limit,
                from: rows.length === 0 ? 0 : offset + 1,
                to: rows.length === 0 ? 0 : offset + rows.length,
                hasNextPage: !isAll && page < pages,
                hasPreviousPage: page > 1,
            },
        };
    }
}
