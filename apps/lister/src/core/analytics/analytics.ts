import {
    decodeQuote,
    OpportunityQuotesKey,
    quoteField,
} from "@arbitrator/contracts";
import { redis } from "bun";
import { inArray, sql, type SQL } from "drizzle-orm";

import { database } from "../../database/connection";
import { chainLink } from "../chain-link/chain-link.sql";
import { chain } from "../chain/chain.sql";
import { cryptocurrency } from "../cryptocurrency/cryptocurrency.sql";
import { exchange } from "../exchange/exchange.sql";
import { Market } from "../market/market";
import { market } from "../market/market.sql";
import {
    transferGapIssues,
    type TransferGap,
    type TransferGapIssue,
    type TransferGapList,
    type TransferGapOrderBy,
    type TransferGapQuery,
    type UnpricedCoin,
    type UnpricedCoinList,
    type UnpricedOrderBy,
    type UnpricedQuery,
    type UnpricedState,
    unpricedStates,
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

/* -------------------------------------------------------------------------- */
/* Unpriced coins                                                              */
/* -------------------------------------------------------------------------- */

type UnpricedSortRow = {
    row: UnpricedCoin;
    coinName: string;
    exchangeName: string;
    exchangeSymbol: string;
};

/** Order expressions per sort key, over the enriched row. */
function compareUnpriced(
    a: UnpricedSortRow,
    b: UnpricedSortRow,
    orderBy: UnpricedOrderBy,
    direction: 1 | -1,
): number {
    const key = (entry: UnpricedSortRow): string => {
        switch (orderBy) {
            case "exchange":
                return entry.exchangeName.toLowerCase();
            case "exchangeSymbol":
                return entry.exchangeSymbol.toLowerCase();
            case "state":
                return entry.row.state;
            case "cryptocurrency":
            default:
                return entry.coinName.toLowerCase();
        }
    };

    const diff = key(a).localeCompare(key(b));

    if (diff !== 0) return diff * direction;

    return (
        a.row.cryptocurrency.name.localeCompare(b.row.cryptocurrency.name) ||
        a.row.exchange.name.localeCompare(b.row.exchange.name)
    );
}

/** Undefined means the pair is priced on both sides and is not an issue. */
function classifyQuote(
    quote:
        | {
              buyPrice: number;
              buyVolume: number;
              sellPrice: number;
              sellVolume: number;
          }
        | undefined,
): UnpricedState | undefined {
    if (!quote) return "no-message";

    const noBuy = quote.buyPrice <= 0 || quote.buyVolume <= 0;
    const noSell = quote.sellPrice <= 0 || quote.sellVolume <= 0;

    if (!noBuy && !noSell) return undefined;

    if (noBuy && noSell) return "no-liquidity";

    return "one-sided";
}

export namespace Analytics {
    /**
     * Streamed (exchange, coin) subscriptions that currently have no usable
     * price. Derived from the same desired subscription set the sender uses,
     * joined with the receiver's live quotes in Redis, so a market that is
     * unassigned, has trading disabled, or lost its route simply disappears.
     */
    export async function listUnpricedCoins(
        query: UnpricedQuery,
    ): Promise<UnpricedCoinList> {
        const page = query.page ?? 1;
        const limit = query.limit ?? 20;
        const orderBy = query.orderBy ?? "cryptocurrency";
        const direction: 1 | -1 = query.order === "desc" ? -1 : 1;
        const exchangeIds = query.exchangeIds ?? [];

        // SAFETY: the keys are exactly `unpricedStates`, every `UnpricedState` once.
        const emptyCounts = Object.fromEntries(
            unpricedStates.map((state) => [state, 0]),
        ) as Record<UnpricedState, number>;

        if (exchangeIds.length < 2) {
            return {
                data: [],
                counts: emptyCounts,
                meta: {
                    items: 0,
                    pages: 0,
                    page,
                    limit,
                    from: 0,
                    to: 0,
                    hasNextPage: false,
                    hasPreviousPage: false,
                },
            };
        }

        const desired = await Market.listTransferableCoins(exchangeIds);

        if (desired.subscriptions.length === 0) {
            return {
                data: [],
                counts: emptyCounts,
                meta: {
                    items: 0,
                    pages: 0,
                    page,
                    limit,
                    from: 0,
                    to: 0,
                    hasNextPage: false,
                    hasPreviousPage: false,
                },
            };
        }

        const fields = desired.subscriptions.map((item) =>
            quoteField(item.exchangeId, item.cmcId),
        );

        const values =
            fields.length > 0
                ? await redis.hmget(OpportunityQuotesKey, fields)
                : [];

        const quoteByField = new Map<
            string,
            {
                buyPrice: number;
                buyVolume: number;
                sellPrice: number;
                sellVolume: number;
            }
        >();

        for (let index = 0; index < fields.length; index += 1) {
            const field = fields[index]!;
            const value = values[index];

            if (value === null || value === undefined) continue;

            const quote = decodeQuote(field, value);

            if (quote) quoteByField.set(field, quote);
        }

        const cmcIds = [
            ...new Set(desired.subscriptions.map((item) => item.cmcId)),
        ];

        const [coins, exchanges] = await Promise.all([
            database
                .select()
                .from(cryptocurrency)
                .where(inArray(cryptocurrency.cmcId, cmcIds)),
            database
                .select()
                .from(exchange)
                .where(
                    inArray(
                        exchange.id,
                        desired.subscriptions.map((item) => item.exchangeId),
                    ),
                ),
        ]);

        const coinByCmcId = new Map(coins.map((row) => [row.cmcId, row]));

        const exchangeById = new Map(exchanges.map((row) => [row.id, row]));

        const search = query.search?.trim().toLowerCase() ?? "";

        const rows: UnpricedSortRow[] = [];

        for (const subscription of desired.subscriptions) {
            const coin = coinByCmcId.get(subscription.cmcId);
            const venue = exchangeById.get(subscription.exchangeId);

            if (!coin || !venue) continue;

            const field = quoteField(
                subscription.exchangeId,
                subscription.cmcId,
            );

            const quote = quoteByField.get(field);

            const state = classifyQuote(quote);

            if (state === undefined) continue;

            if (
                query.exchangeId !== undefined &&
                subscription.exchangeId !== query.exchangeId
            ) {
                continue;
            }

            if (search !== "") {
                const haystack = [
                    coin.name,
                    coin.symbol,
                    coin.slug,
                    venue.name,
                    venue.slug,
                    subscription.symbol,
                ]
                    .join(" ")
                    .toLowerCase();

                if (!haystack.includes(search)) continue;
            }

            const row: UnpricedCoin = {
                id: `${subscription.exchangeId}:${subscription.cmcId}`,
                state,
                cryptocurrency: {
                    id: coin.id,
                    name: coin.name,
                    symbol: coin.symbol,
                    slug: coin.slug,
                    logo: coin.logo,
                    cmcId: coin.cmcId,
                },
                exchange: {
                    id: venue.id,
                    name: venue.name,
                    slug: venue.slug,
                    logo: venue.logo,
                },
                exchangeSymbol: subscription.symbol,
                buyPrice: quote ? quote.buyPrice : null,
                sellPrice: quote ? quote.sellPrice : null,
                buyVolume: quote ? quote.buyVolume : null,
                sellVolume: quote ? quote.sellVolume : null,
            };

            rows.push({
                row,
                coinName: coin.name,
                exchangeName: venue.name,
                exchangeSymbol: subscription.symbol,
            });
        }

        const counts = { ...emptyCounts };

        for (const entry of rows) {
            counts[entry.row.state] += 1;
        }

        const selectedStates =
            query.state && query.state.length > 0 ? query.state : undefined;

        const filtered = selectedStates
            ? rows.filter((entry) => selectedStates.includes(entry.row.state))
            : rows;

        filtered.sort((a, b) => compareUnpriced(a, b, orderBy, direction));

        const total = filtered.length;
        const isAll = limit === -1;
        const offset = isAll ? 0 : (page - 1) * limit;

        const pageRows = isAll
            ? filtered
            : filtered.slice(offset, offset + limit);

        const pages = isAll ? 1 : Math.ceil(total / limit);

        return {
            data: pageRows.map((entry) => entry.row),
            counts,
            meta: {
                items: total,
                pages,
                page,
                limit,
                from: pageRows.length === 0 ? 0 : offset + 1,
                to: pageRows.length === 0 ? 0 : offset + pageRows.length,
                hasNextPage: !isAll && page < pages,
                hasPreviousPage: page > 1,
            },
        };
    }
}
