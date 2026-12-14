import {
    decodeQuote,
    type JsonValue,
    type OpportunityLeg,
    OpportunityLegsKey,
    opportunityLegsSchema,
    type OpportunityQuote,
    OpportunityQuotesKey,
    quoteField,
} from "@arbitrator/contracts";
import { redis } from "bun";
import { inArray } from "drizzle-orm";
import { Value } from "typebox/value";

import { database } from "../../database/connection";
import { logger } from "../../logger";
import { chainLink } from "../chain-link/chain-link.sql";
import { cryptocurrency } from "../cryptocurrency/cryptocurrency.sql";
import { exchange } from "../exchange/exchange.sql";
import { market } from "../market/market.sql";
import type { OpportunityRouteKey } from "./opportunity.constants";
import type {
    OpportunitySignal,
    OpportunitySignalCoin,
    OpportunitySignalExchange,
} from "./opportunity.schema";

/**
 * Opportunities have no Postgres table. The legs (which coin can move from
 * which exchange to which) are a JSON value in Redis, replaced by `sync`; the
 * live prices are the receiver's quote hash. `list` joins the two in memory.
 * Postgres is only read for the catalog the legs are derived from (markets,
 * chain links) and the exchange/coin labels of the board.
 */

export type OpportunitySortKey = "profitPercentage" | "profitVolume";

type ChainLinkSide = {
    chainId: number;
    withdrawEnabled: boolean;
    depositEnabled: boolean;
};

function legKey(leg: OpportunityLeg): string {
    return `${leg.cmcId}:${leg.buyExchangeId}:${leg.sellExchangeId}`;
}

export namespace Opportunity {
    /**
     * Directed transferable legs for the given exchanges. A leg exists when the
     * buy side can withdraw and the sell side can deposit on a shared chain, and
     * both markets have trading enabled.
     */
    export async function computeRoutes(
        exchangeIds: number[],
    ): Promise<OpportunityLeg[]> {
        if (exchangeIds.length < 2) return [];

        const markets = await database
            .select({
                id: market.id,
                exchangeId: market.exchangeId,
                cryptocurrencyId: market.cryptocurrencyId,
                tradeEnabled: market.tradeEnabled,
                exchangeSymbol: market.exchangeSymbol,
            })
            .from(market)
            .where(inArray(market.exchangeId, exchangeIds));

        if (markets.length === 0) return [];

        const cryptocurrencyIds = [
            ...new Set(markets.map((row) => row.cryptocurrencyId)),
        ];

        const coins = await database
            .select({ id: cryptocurrency.id, cmcId: cryptocurrency.cmcId })
            .from(cryptocurrency)
            .where(inArray(cryptocurrency.id, cryptocurrencyIds));

        const cmcById = new Map(coins.map((row) => [row.id, row.cmcId]));

        const links = await database
            .select()
            .from(chainLink)
            .where(
                inArray(
                    chainLink.marketId,
                    markets.map((row) => row.id),
                ),
            );

        const linksByMarket = new Map<number, ChainLinkSide[]>();

        for (const link of links) {
            const bucket = linksByMarket.get(link.marketId) ?? [];
            bucket.push({
                chainId: link.chainId,
                withdrawEnabled: link.withdrawEnabled,
                depositEnabled: link.depositEnabled,
            });
            linksByMarket.set(link.marketId, bucket);
        }

        const byCryptocurrency = new Map<number, typeof markets>();

        for (const row of markets) {
            const bucket = byCryptocurrency.get(row.cryptocurrencyId) ?? [];
            bucket.push(row);
            byCryptocurrency.set(row.cryptocurrencyId, bucket);
        }

        const routes = new Map<string, OpportunityLeg>();

        for (const group of byCryptocurrency.values()) {
            for (let i = 0; i < group.length; i += 1) {
                for (let j = i + 1; j < group.length; j += 1) {
                    const a = group[i]!;
                    const b = group[j]!;

                    if (a.exchangeId === b.exchangeId) continue;

                    if (!a.tradeEnabled || !b.tradeEnabled) continue;

                    const cmcId = cmcById.get(a.cryptocurrencyId);

                    if (cmcId === undefined) continue;

                    const bByChain = new Map(
                        (linksByMarket.get(b.id) ?? []).map((link) => [
                            link.chainId,
                            link,
                        ]),
                    );

                    for (const aLink of linksByMarket.get(a.id) ?? []) {
                        const bLink = bByChain.get(aLink.chainId);

                        if (!bLink) continue;

                        // a → b: withdraw on a, deposit on b.
                        if (aLink.withdrawEnabled && bLink.depositEnabled) {
                            const route: OpportunityLeg = {
                                cmcId,
                                buyExchangeId: a.exchangeId,
                                sellExchangeId: b.exchangeId,
                                buyExchangeSymbol: a.exchangeSymbol,
                                sellExchangeSymbol: b.exchangeSymbol,
                            };

                            routes.set(legKey(route), route);
                        }

                        // b → a: withdraw on b, deposit on a.
                        if (bLink.withdrawEnabled && aLink.depositEnabled) {
                            const route: OpportunityLeg = {
                                cmcId,
                                buyExchangeId: b.exchangeId,
                                sellExchangeId: a.exchangeId,
                                buyExchangeSymbol: b.exchangeSymbol,
                                sellExchangeSymbol: a.exchangeSymbol,
                            };

                            routes.set(legKey(route), route);
                        }
                    }
                }
            }
        }

        return [...routes.values()];
    }

    /**
     * Level-triggered reconciliation of the stored legs against the started
     * exchanges: derive every directed transferable leg and replace the set in
     * Redis. Idempotent: the sender calls it on start/stop and metadata
     * changes. The counts compare against the previous set (created, ticker
     * renamed, deleted); prices are not part of a leg, so nothing is seeded.
     */
    export async function sync(
        exchangeIds: number[],
    ): Promise<{ created: number; updated: number; deleted: number }> {
        const desired = await computeRoutes(exchangeIds);

        const previous = new Map(
            (await readStoredLegs()).map((leg) => [legKey(leg), leg]),
        );

        let created = 0;
        let updated = 0;

        for (const leg of desired) {
            const before = previous.get(legKey(leg));

            if (!before) created += 1;
            else if (
                before.buyExchangeSymbol !== leg.buyExchangeSymbol ||
                before.sellExchangeSymbol !== leg.sellExchangeSymbol
            )
                updated += 1;
        }

        const desiredKeys = new Set(desired.map(legKey));

        const deleted = [...previous.keys()].filter(
            (key) => !desiredKeys.has(key),
        ).length;

        await redis.set(OpportunityLegsKey, JSON.stringify(desired));
        legCache = undefined;

        return { created, updated, deleted };
    }

    /**
     * Profitable signals for the signal board. `route` narrows the read to one
     * or more transfer routes **before** the limit, so a filtered board still
     * gets the top `limit` rows of that selection (60 by default), never 60
     * per route. Absent or empty `route` means every route.
     *
     * Every leg takes the ask of its buy venue and the bid of its sell venue
     * from the quote hash; a leg missing either quote, or with a zero price or
     * volume, or not profitable, is not a signal.
     */
    export async function list(input: {
        orderBy: OpportunitySortKey;
        order: "asc" | "desc";
        route?: OpportunityRouteKey | OpportunityRouteKey[];
        limit?: number;
    }): Promise<OpportunitySignal[]> {
        const [legs, quotes] = await Promise.all([readLegs(), readQuotes()]);

        const routes = new Set(
            input.route === undefined
                ? []
                : Array.isArray(input.route)
                  ? input.route
                  : [input.route],
        );

        const signals: OpportunitySignal[] = [];

        for (const leg of legs) {
            if (routes.size > 0 && !routes.has(leg.route)) continue;

            const buy = quotes.get(quoteField(leg.buyExchangeId, leg.cmcId));
            const sell = quotes.get(quoteField(leg.sellExchangeId, leg.cmcId));

            if (!buy || !sell) continue;

            // Buying on the buy venue pays its ask; selling on the sell venue
            // receives its bid (see `OpportunityQuote`).
            const buyPrice = buy.buyPrice;
            const buyVolume = buy.buyVolume;
            const sellPrice = sell.sellPrice;
            const sellVolume = sell.sellVolume;

            if (
                buyPrice === 0 ||
                sellPrice === 0 ||
                buyVolume === 0 ||
                sellVolume === 0
            )
                continue;

            const profitPercentage = (sellPrice - buyPrice) / buyPrice;

            if (!(profitPercentage > 0)) continue;

            signals.push({
                ...leg,
                buyPrice,
                sellPrice,
                buyVolume,
                sellVolume,
                profitPercentage,
                profitVolume:
                    Math.min(buyVolume, sellVolume) * profitPercentage,
            });
        }

        const key = input.orderBy;
        const direction = input.order === "asc" ? 1 : -1;

        signals.sort((a, b) => (a[key] - b[key]) * direction);

        return signals.slice(0, input.limit ?? 60);
    }

    /** A signal without its prices: a leg with its board labels. */
    type SignalLeg = Omit<
        OpportunitySignal,
        | "buyPrice"
        | "sellPrice"
        | "buyVolume"
        | "sellVolume"
        | "profitPercentage"
        | "profitVolume"
    >;

    /**
     * Labelled legs are rebuilt at least this often even without a `sync` in
     * this process (an exchange or coin renamed in the catalog).
     */
    const LEG_CACHE_MS = 30_000;

    /** Reads within this window share one `HGETALL`. */
    const QUOTE_CACHE_MS = 100;

    let legCache: { legs: SignalLeg[]; loadedAt: number } | undefined;

    let legLoad: Promise<SignalLeg[]> | undefined;

    let quoteCache:
        | { quotes: Map<string, OpportunityQuote>; loadedAt: number }
        | undefined;

    let quoteLoad: Promise<Map<string, OpportunityQuote>> | undefined;

    /** The legs `sync` stored; none when absent or malformed (logged). */
    async function readStoredLegs(): Promise<OpportunityLeg[]> {
        const raw = await redis.get(OpportunityLegsKey);

        if (raw === null) return [];

        let value: JsonValue;

        try {
            value = JSON.parse(raw);
        } catch {
            logger.warn(`ignoring unparsable ${OpportunityLegsKey}`);

            return [];
        }

        if (!Value.Check(opportunityLegsSchema, value)) {
            logger.warn(`ignoring malformed ${OpportunityLegsKey}`);

            return [];
        }

        return value;
    }

    async function readLegs(): Promise<SignalLeg[]> {
        if (legCache && performance.now() - legCache.loadedAt < LEG_CACHE_MS)
            return legCache.legs;

        legLoad ??= loadLegs().finally(() => {
            legLoad = undefined;
        });

        return await legLoad;
    }

    /** The stored legs, labelled with their exchanges and coin. */
    async function loadLegs(): Promise<SignalLeg[]> {
        const stored = await readStoredLegs();

        if (stored.length === 0) {
            legCache = { legs: [], loadedAt: performance.now() };

            return [];
        }

        const exchangeIds = [
            ...new Set(
                stored.flatMap((leg) => [
                    leg.buyExchangeId,
                    leg.sellExchangeId,
                ]),
            ),
        ];

        const cmcIds = [...new Set(stored.map((leg) => leg.cmcId))];

        const [exchanges, coins] = await Promise.all([
            database
                .select({
                    id: exchange.id,
                    name: exchange.name,
                    slug: exchange.slug,
                    logo: exchange.logo,
                    baseCurrency: exchange.baseCurrency,
                })
                .from(exchange)
                .where(inArray(exchange.id, exchangeIds)),
            database
                .select({
                    cmcId: cryptocurrency.cmcId,
                    name: cryptocurrency.name,
                    symbol: cryptocurrency.symbol,
                    logo: cryptocurrency.logo,
                })
                .from(cryptocurrency)
                .where(inArray(cryptocurrency.cmcId, cmcIds)),
        ]);

        const exchangeById = new Map<number, OpportunitySignalExchange>(
            exchanges.map((row) => [row.id, row]),
        );

        const coinByCmcId = new Map<number, OpportunitySignalCoin>(
            coins.map((row) => [row.cmcId, row]),
        );

        const legs: SignalLeg[] = [];

        for (const leg of stored) {
            const buyExchange = exchangeById.get(leg.buyExchangeId);
            const sellExchange = exchangeById.get(leg.sellExchangeId);
            const coin = coinByCmcId.get(leg.cmcId);

            // A leg whose exchange or coin left the catalog until the next sync.
            if (!buyExchange || !sellExchange || !coin) continue;

            // Both sides are `usdt | idr`, so this is one of the four routes.
            const route: OpportunityRouteKey = `${buyExchange.baseCurrency}-${sellExchange.baseCurrency}`;

            legs.push({ ...leg, route, buyExchange, sellExchange, coin });
        }

        legCache = { legs, loadedAt: performance.now() };

        return legs;
    }

    async function readQuotes(): Promise<Map<string, OpportunityQuote>> {
        if (
            quoteCache &&
            performance.now() - quoteCache.loadedAt < QUOTE_CACHE_MS
        )
            return quoteCache.quotes;

        quoteLoad ??= loadQuotes().finally(() => {
            quoteLoad = undefined;
        });

        return await quoteLoad;
    }

    async function loadQuotes(): Promise<Map<string, OpportunityQuote>> {
        const entries = await redis.hgetall(OpportunityQuotesKey);
        const quotes = new Map<string, OpportunityQuote>();

        for (const [field, value] of Object.entries(entries)) {
            const quote = decodeQuote(field, value);

            if (quote) quotes.set(field, quote);
        }

        quoteCache = { quotes, loadedAt: performance.now() };

        return quotes;
    }
}
