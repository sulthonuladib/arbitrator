import {
    and,
    asc,
    desc,
    eq,
    gt,
    gte,
    inArray,
    notInArray,
    or,
    sql,
} from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";

import { database } from "../../database/connection";
import { cryptocurrency } from "../cryptocurrency/cryptocurrency.sql";
import { exchange } from "../exchange/exchange.sql";
import { Opportunity, type OpportunityRoute } from "../opportunity/opportunity";
import {
    OPPORTUNITY_ROUTES,
    type OpportunityRouteKey,
} from "../opportunity/opportunity.constants";
import type { PriceGapSignal } from "./price-gap.schema";
import { priceGap, tickerPrice } from "./price-gap.sql";

const routeKey = (route: {
    cmcId: number;
    buyExchangeId: number;
    sellExchangeId: number;
}) => `${route.cmcId}:${route.buyExchangeId}:${route.sellExchangeId}`;

/** Same reason as `opportunity.sync`: stay under PostgreSQL's 65,535 parameters. */
const SYNC_CHUNK = 500;
/** One upserted row binds four parameters. */
const TICK_CHUNK = 5000;

function chunks<T>(rows: readonly T[], size: number): T[][] {
    const batched: T[][] = [];
    for (let start = 0; start < rows.length; start += size) {
        batched.push(rows.slice(start, start + size));
    }
    return batched;
}

export namespace PriceGap {
    /**
     * Level-triggered reconciliation of `price_gap` against the exchanges whose
     * ticker workers are started. The legs are exactly `opportunity`'s
     * (`Opportunity.computeRoutes`); only the table and its started set differ.
     * A leg is listed once both of its exchanges have a `ticker_price` for the
     * coin. Prices of exchanges that are no longer started are dropped here.
     */
    export async function sync(
        exchangeIds: number[],
    ): Promise<{ created: number; updated: number; deleted: number }> {
        const desired = await Opportunity.computeRoutes(exchangeIds);
        const desiredKeys = new Set(desired.map(routeKey));

        return await database.transaction(async (tx) => {
            const existing = await tx
                .select({
                    id: priceGap.id,
                    cmcId: priceGap.cmcId,
                    buyExchangeId: priceGap.buyExchangeId,
                    sellExchangeId: priceGap.sellExchangeId,
                    buyExchangeSymbol: priceGap.buyExchangeSymbol,
                    sellExchangeSymbol: priceGap.sellExchangeSymbol,
                })
                .from(priceGap);

            const existingByKey = new Map<string, (typeof existing)[number]>();
            const staleIds: number[] = [];
            for (const row of existing) {
                const key = routeKey(row);
                existingByKey.set(key, row);
                if (!desiredKeys.has(key)) staleIds.push(row.id);
            }

            const missing: OpportunityRoute[] = [];
            const renamed: Array<{ id: number; route: OpportunityRoute }> = [];
            for (const route of desired) {
                const row = existingByKey.get(routeKey(route));
                if (!row) {
                    missing.push(route);
                    continue;
                }
                if (
                    row.buyExchangeSymbol !== route.buyExchangeSymbol ||
                    row.sellExchangeSymbol !== route.sellExchangeSymbol
                ) {
                    renamed.push({ id: row.id, route });
                }
            }

            for (const batch of chunks(staleIds, SYNC_CHUNK)) {
                await tx.delete(priceGap).where(inArray(priceGap.id, batch));
            }

            for (const batch of chunks(missing, SYNC_CHUNK)) {
                await tx.insert(priceGap).values(
                    batch.map((route) => ({
                        cmcId: route.cmcId,
                        buyExchangeId: route.buyExchangeId,
                        sellExchangeId: route.sellExchangeId,
                        buyExchangeSymbol: route.buyExchangeSymbol,
                        sellExchangeSymbol: route.sellExchangeSymbol,
                    })),
                );
            }

            for (const { id, route } of renamed) {
                await tx
                    .update(priceGap)
                    .set({
                        buyExchangeSymbol: route.buyExchangeSymbol,
                        sellExchangeSymbol: route.sellExchangeSymbol,
                    })
                    .where(eq(priceGap.id, id));
            }

            await tx
                .delete(tickerPrice)
                .where(
                    exchangeIds.length > 0
                        ? notInArray(tickerPrice.exchangeId, exchangeIds)
                        : undefined,
                );

            return {
                created: missing.length,
                updated: renamed.length,
                deleted: staleIds.length,
            };
        });
    }

    /**
     * Write one exchange's ticker batch into `ticker_price`: one upsert per
     * chunk, touching only this exchange's rows. Rows are sorted by coin so
     * two batches of the same exchange (every receiver process competes on the
     * queue) lock in the same order and cannot deadlock.
     *
     * `at` is the worker's flush time, not the write time: batches can be
     * written out of order, and a row is only overwritten by a batch at least
     * as new.
     */
    export async function applyTicker(input: {
        exchangeId: number;
        /** IDR, already normalized per token. */
        prices: Array<{ cmcId: number; price: number }>;
        /** Worker flush time of the batch. */
        at: Date;
    }): Promise<void> {
        const latest = new Map<number, number>();
        for (const row of input.prices) {
            if (Number.isFinite(row.price) && row.price > 0) {
                latest.set(row.cmcId, row.price);
            }
        }
        if (latest.size === 0) return;
        const rows = [...latest]
            .sort((a, b) => a[0] - b[0])
            .map(([cmcId, price]) => ({
                exchangeId: input.exchangeId,
                cmcId,
                price,
                updatedAt: input.at,
            }));

        for (const batch of chunks(rows, TICK_CHUNK)) {
            await database
                .insert(tickerPrice)
                .values(batch)
                .onConflictDoUpdate({
                    target: [tickerPrice.exchangeId, tickerPrice.cmcId],
                    set: {
                        price: sql`excluded."price"`,
                        updatedAt: sql`excluded."updatedAt"`,
                    },
                    setWhere: sql`${tickerPrice.updatedAt} <= excluded."updatedAt"`,
                });
        }
    }

    /**
     * Positive gaps for the maker board, largest first: legs joined with both
     * sides' `ticker_price`, gap computed at read time. Same route filter as
     * `Opportunity.list` (applied before the limit). `maxAgeMs` drops a leg
     * whose older side is staler than that.
     */
    export async function list(input: {
        order: "asc" | "desc";
        route?: OpportunityRouteKey | OpportunityRouteKey[];
        maxAgeMs?: number;
        limit?: number;
    }): Promise<PriceGapSignal[]> {
        const buyExchange = alias(exchange, "buy_exchange");
        const sellExchange = alias(exchange, "sell_exchange");
        const buyTick = alias(tickerPrice, "buy_tick");
        const sellTick = alias(tickerPrice, "sell_tick");
        const gap = sql<number>`(${sellTick.price} - ${buyTick.price}) / ${buyTick.price}`;

        const routes =
            input.route === undefined
                ? []
                : Array.isArray(input.route)
                  ? input.route
                  : [input.route];

        const routeFilter =
            routes.length > 0
                ? or(
                      ...routes.map((route) => {
                          const pair = OPPORTUNITY_ROUTES[route];
                          return and(
                              eq(buyExchange.baseCurrency, pair.buy),
                              eq(sellExchange.baseCurrency, pair.sell),
                          );
                      }),
                  )
                : undefined;

        const since =
            input.maxAgeMs === undefined
                ? undefined
                : new Date(Date.now() - input.maxAgeMs);
        const ageFilter = since
            ? and(gte(buyTick.updatedAt, since), gte(sellTick.updatedAt, since))
            : undefined;

        const rows = await database
            .select({
                id: priceGap.id,
                cmcId: priceGap.cmcId,
                buyExchangeId: priceGap.buyExchangeId,
                sellExchangeId: priceGap.sellExchangeId,
                buyExchangeSymbol: priceGap.buyExchangeSymbol,
                sellExchangeSymbol: priceGap.sellExchangeSymbol,
                buyPrice: buyTick.price,
                sellPrice: sellTick.price,
                buyUpdatedAt: buyTick.updatedAt,
                sellUpdatedAt: sellTick.updatedAt,
                gapPercentage: gap,
                buyExchange: {
                    id: buyExchange.id,
                    name: buyExchange.name,
                    slug: buyExchange.slug,
                    logo: buyExchange.logo,
                    baseCurrency: buyExchange.baseCurrency,
                },
                sellExchange: {
                    id: sellExchange.id,
                    name: sellExchange.name,
                    slug: sellExchange.slug,
                    logo: sellExchange.logo,
                    baseCurrency: sellExchange.baseCurrency,
                },
                coin: {
                    cmcId: cryptocurrency.cmcId,
                    name: cryptocurrency.name,
                    symbol: cryptocurrency.symbol,
                    logo: cryptocurrency.logo,
                },
            })
            .from(priceGap)
            .innerJoin(
                buyTick,
                and(
                    eq(buyTick.exchangeId, priceGap.buyExchangeId),
                    eq(buyTick.cmcId, priceGap.cmcId),
                ),
            )
            .innerJoin(
                sellTick,
                and(
                    eq(sellTick.exchangeId, priceGap.sellExchangeId),
                    eq(sellTick.cmcId, priceGap.cmcId),
                ),
            )
            .innerJoin(buyExchange, eq(priceGap.buyExchangeId, buyExchange.id))
            .innerJoin(
                sellExchange,
                eq(priceGap.sellExchangeId, sellExchange.id),
            )
            .innerJoin(cryptocurrency, eq(priceGap.cmcId, cryptocurrency.cmcId))
            .where(
                and(
                    // `ticker_price` only holds positive prices, so the
                    // division is safe.
                    gt(sellTick.price, buyTick.price),
                    ageFilter,
                    routeFilter,
                ),
            )
            .orderBy(input.order === "asc" ? asc(gap) : desc(gap))
            .limit(input.limit ?? 60);

        return rows.map((row) => ({
            ...row,
            route: `${row.buyExchange.baseCurrency}-${row.sellExchange.baseCurrency}` as OpportunityRouteKey,
            buyUpdatedAt: row.buyUpdatedAt.getTime(),
            sellUpdatedAt: row.sellUpdatedAt.getTime(),
            gapPercentage: Number(row.gapPercentage),
        }));
    }
}
