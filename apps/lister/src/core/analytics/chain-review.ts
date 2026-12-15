import { sql, type SQL } from "drizzle-orm";

import { database } from "../../database/connection";
import { mergeNetworks } from "../chain-alias/chain-alias";
import { UNMAPPED_CHAIN_CODE } from "../chain/chain.constant";
import type {
    ChainReview,
    ChainReviewList,
    ChainReviewOrderBy,
    ChainReviewQuery,
} from "./chain-review.schema";

/** One pending chain, as the page query returns it. */
export type ChainReviewSqlRow = {
    id: number;
    code: string;
    name: string;
    links: number | string;
    coins: number | string;
    createdAt: Date | string;
    suggestionId: number | null;
    suggestionName: string | null;
    suggestionCode: string | null;
    sharedContracts: number | string | null;
};

/** One (chain, exchange) usage of a pending chain on the page. */
export type ChainReviewUsageSqlRow = {
    chainId: number;
    exchangeId: number;
    exchangeName: string;
    exchangeSlug: string;
    exchangeLogo: string;
    links: number | string;
    labels: string | null;
};

/** Fixed expressions per sort key: the key never reaches SQL as text. */
const ORDER_EXPRESSIONS: Record<ChainReviewOrderBy, SQL> = {
    links: sql`"links"`,
    coins: sql`"coins"`,
    code: sql`lower("code")`,
    createdAt: sql`"createdAt"`,
};

/**
 * Pending chains with their usage totals and the best suggestion: the known
 * chain other exchanges list the most of the same contracts on, when that
 * covers at least half of the chain's coins.
 */
const reviewQuery = sql`
    with pending as (
        select id, code, name, "createdAt"
        from chain
        where "reviewStatus" = 'pending'
            and upper(code) <> ${UNMAPPED_CHAIN_CODE}
    ),
    usage as (
        select
            chain_link."chainId" as "chainId",
            count(*) as "links",
            count(distinct market."cryptocurrencyId") as "coins"
        from chain_link
        join market on market.id = chain_link."marketId"
        where chain_link."chainId" in (select id from pending)
        group by chain_link."chainId"
    ),
    evidence as (
        select distinct on (source_link."chainId")
            source_link."chainId" as "chainId",
            other_chain.id as "suggestionId",
            other_chain.name as "suggestionName",
            other_chain.code as "suggestionCode",
            count(distinct source_market."cryptocurrencyId")
                as "sharedContracts"
        from chain_link as source_link
        join market as source_market
            on source_market.id = source_link."marketId"
        join market as other_market
            on other_market."cryptocurrencyId" = source_market."cryptocurrencyId"
            and other_market."exchangeId" <> source_market."exchangeId"
        join chain_link as other_link
            on other_link."marketId" = other_market.id
            and lower(other_link.contract) = lower(source_link.contract)
        join chain as other_chain on other_chain.id = other_link."chainId"
        where source_link."chainId" in (select id from pending)
            and coalesce(source_link.contract, '') <> ''
            and other_link."chainId" <> source_link."chainId"
            and other_chain."reviewStatus" <> 'pending'
            and upper(other_chain.code) <> ${UNMAPPED_CHAIN_CODE}
        group by source_link."chainId", other_chain.id, other_chain.name,
            other_chain.code
        order by source_link."chainId",
            count(distinct source_market."cryptocurrencyId") desc,
            other_chain.code asc
    )
    select
        pending.id as "id",
        pending.code as "code",
        pending.name as "name",
        pending."createdAt" as "createdAt",
        coalesce(usage."links", 0) as "links",
        coalesce(usage."coins", 0) as "coins",
        evidence."suggestionId" as "suggestionId",
        evidence."suggestionName" as "suggestionName",
        evidence."suggestionCode" as "suggestionCode",
        evidence."sharedContracts" as "sharedContracts"
    from pending
    left join usage on usage."chainId" = pending.id
    -- Only a majority is a suggestion: one omnichain token sharing its
    -- address with BSC says nothing about ROBINHOOD.
    left join evidence on evidence."chainId" = pending.id
        and evidence."sharedContracts" * 2 >= coalesce(usage."coins", 0)
`;

function filterConditions(query: ChainReviewQuery): SQL[] {
    const conditions: SQL[] = [];

    const search = query.search?.trim();

    if (search) {
        const pattern = `%${search}%`;
        conditions.push(sql`(
            "code" ilike ${pattern}
            or "name" ilike ${pattern}
            or exists (
                select 1 from chain_link
                where chain_link."chainId" = review."id"
                    and chain_link.network ilike ${pattern}
            )
        )`);
    }

    if (query.exchangeId !== undefined) {
        conditions.push(sql`exists (
            select 1 from chain_link
            join market on market.id = chain_link."marketId"
            where chain_link."chainId" = review."id"
                and market."exchangeId" = ${query.exchangeId}
        )`);
    }

    return conditions;
}

function whereClause(conditions: SQL[]): SQL {
    return conditions.length > 0
        ? sql`where ${sql.join(conditions, sql` and `)}`
        : sql``;
}

/** Raw `execute` bypasses drizzle's column mapping, so normalise here. */
export function toChainReview(
    row: ChainReviewSqlRow,
    usage: readonly ChainReviewUsageSqlRow[],
): ChainReview {
    return {
        id: row.id,
        code: row.code,
        name: row.name,
        links: Number(row.links),
        coins: Number(row.coins),
        exchanges: usage.flatMap((entry) =>
            entry.chainId === row.id
                ? [
                      {
                          id: entry.exchangeId,
                          name: entry.exchangeName,
                          slug: entry.exchangeSlug,
                          logo: entry.exchangeLogo,
                          labels:
                              mergeNetworks(entry.labels)?.split(", ") ?? [],
                          links: Number(entry.links),
                      },
                  ]
                : [],
        ),
        suggestion:
            row.suggestionId === null
                ? null
                : {
                      chain: {
                          id: row.suggestionId,
                          name: row.suggestionName ?? "",
                          code: row.suggestionCode ?? "",
                      },
                      sharedContracts: Number(row.sharedContracts ?? 0),
                  },
        createdAt:
            row.createdAt instanceof Date
                ? row.createdAt
                : new Date(row.createdAt),
    };
}

export namespace ChainReviews {
    /**
     * Chains no one has reviewed yet: each is either another exchange's name
     * for a known chain (assign it) or a network of its own (keep it).
     * Read-only; the actions live on `/chain-alias` and `/chain/:id`.
     */
    export async function list(
        query: ChainReviewQuery,
    ): Promise<ChainReviewList> {
        const page = query.page ?? 1;
        const limit = query.limit ?? 20;
        const orderBy = query.orderBy ?? "links";
        const direction = query.order === "asc" ? sql`asc` : sql`desc`;

        const where = whereClause(filterConditions(query));

        const isAll = limit === -1;
        const offset = isAll ? 0 : (page - 1) * limit;
        const pagination = isAll ? sql`` : sql`limit ${limit} offset ${offset}`;

        const [rows, countRows] = await Promise.all([
            database.execute<ChainReviewSqlRow>(sql`
                select * from (${reviewQuery}) as review
                ${where}
                order by ${ORDER_EXPRESSIONS[orderBy]} ${direction} nulls last,
                    lower("code") asc,
                    "id" asc
                ${pagination}
            `),
            database.execute<{ count: number | string }>(sql`
                select count(*) as "count"
                from (${reviewQuery}) as review
                ${where}
            `),
        ]);

        const chainIds = rows.map((row) => row.id);

        const usage =
            chainIds.length === 0
                ? []
                : await database.execute<ChainReviewUsageSqlRow>(sql`
                      select
                          chain_link."chainId" as "chainId",
                          exchange.id as "exchangeId",
                          exchange.name as "exchangeName",
                          exchange.slug as "exchangeSlug",
                          exchange.logo as "exchangeLogo",
                          count(*) as "links",
                          string_agg(distinct chain_link.network, ',')
                              as "labels"
                      from chain_link
                      join market on market.id = chain_link."marketId"
                      join exchange on exchange.id = market."exchangeId"
                      where chain_link."chainId" in (${sql.join(
                          chainIds.map((id) => sql`${id}`),
                          sql`, `,
                      )})
                      group by chain_link."chainId", exchange.id, exchange.name,
                          exchange.slug, exchange.logo
                      order by exchange.name asc
                  `);

        const total = Number(countRows[0]?.count ?? 0);
        const pages = isAll ? 1 : Math.ceil(total / limit);

        return {
            data: rows.map((row) => toChainReview(row, usage)),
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
