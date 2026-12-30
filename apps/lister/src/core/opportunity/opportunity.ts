import {
    decodeQuote,
    decodeVolumeSignals,
    type JsonValue,
    type OpportunityLeg,
    OpportunityLegsKey,
    opportunityLegsSchema,
    type OpportunityQuote,
    OpportunityQuotesKey,
    quoteField,
    routingPairKey,
    type VolumeSignals,
    VolumeSignalsKey,
} from "@arbitrator/contracts";
import { redis } from "bun";
import { inArray } from "drizzle-orm";
import { Value } from "typebox/value";

import { FreshCache } from "../../common/fresh-cache";
import { database } from "../../database/connection";
import { logger } from "../../logger";
import { chainLink } from "../chain-link/chain-link.sql";
import { cryptocurrency } from "../cryptocurrency/cryptocurrency.sql";
import { exchange } from "../exchange/exchange.sql";
import { market } from "../market/market.sql";
import { SettingsStore } from "../settings/settings";
import type { OpportunityRouteKey } from "./opportunity.constants";
import type {
    OpportunityVolumeInput,
    OpportunityVolumeOutput,
    OpportunitySignal,
    OpportunitySignalCoin,
    OpportunitySignalExchange,
} from "./opportunity.schema";
import {
    legKey,
    listAtVolume,
    MIN_PROFIT_PERCENTAGE,
    routeSet,
    type SignalLeg,
} from "./opportunity.volume";

export type OpportunitySortKey = "profitPercentage" | "profitVolume";

type ChainLinkSide = {
    chainId: number;
    withdrawEnabled: boolean;
    depositEnabled: boolean;
};

const LEG_CACHE_MS = 30_000;
const QUOTE_CACHE_MS = 100;

/** The engine writes once a second; every list open shares one read. */
const VOLUME_CACHE_MS = 250;

export namespace Opportunity {
    export async function computeRoutes(
        exchangeIds: number[],
    ): Promise<OpportunityLeg[]> {
        if (exchangeIds.length < 2) return [];

        const settings = await SettingsStore.get();
        const disabledRoutingPairs = new Set(settings.disabledRoutingPairs);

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

                    if (
                        disabledRoutingPairs.has(
                            routingPairKey(a.exchangeId, b.exchangeId),
                        )
                    ) {
                        continue;
                    }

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

    export async function sync(
        exchangeIds: number[],
    ): Promise<{ count: number }> {
        const desired = await computeRoutes(exchangeIds);

        await redis.set(OpportunityLegsKey, JSON.stringify(desired));
        legCache.invalidate();
        legByKeyCache.invalidate();

        return { count: desired.length };
    }

    export async function list(input: {
        orderBy: OpportunitySortKey;
        order: "asc" | "desc";
        route?: OpportunityRouteKey | OpportunityRouteKey[];
        minimumProfit?: number;
        limit?: number;
    }): Promise<OpportunitySignal[]> {
        const [legs, quotes] = await Promise.all([
            legCache.get(),
            quoteCache.get(),
        ]);

        const routes = routeSet(input.route);
        const minimumProfit = input.minimumProfit ?? 0;

        const signals: OpportunitySignal[] = [];

        for (const leg of legs) {
            if (routes.size > 0 && !routes.has(leg.route)) continue;

            const buy = quotes.get(quoteField(leg.buyExchangeId, leg.cmcId));
            const sell = quotes.get(quoteField(leg.sellExchangeId, leg.cmcId));

            if (!buy || !sell) continue;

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

            if (!(profitPercentage >= MIN_PROFIT_PERCENTAGE)) continue;

            const profitVolume =
                Math.min(buyVolume, sellVolume) * profitPercentage;

            if (profitVolume < minimumProfit) continue;

            signals.push({
                ...leg,
                buyPrice,
                sellPrice,
                buyVolume,
                sellVolume,
                profitPercentage,
                profitVolume,
            });
        }

        const key = input.orderBy;
        const direction = input.order === "asc" ? 1 : -1;

        signals.sort((a, b) => (a[key] - b[key]) * direction);

        return signals.slice(0, input.limit ?? 60);
    }

    /** The engine's routes, each at its best size or at one fixed size. */
    export async function listByVolume(
        input: OpportunityVolumeInput,
    ): Promise<OpportunityVolumeOutput> {
        const [results, legs] = await Promise.all([
            volumeCache.get(),
            legByKeyCache.get(),
        ]);

        return listAtVolume(input, results, legs);
    }

    const legCache = new FreshCache<SignalLeg[]>(LEG_CACHE_MS, loadLegs);

    const legByKeyCache = new FreshCache<Map<string, SignalLeg>>(
        LEG_CACHE_MS,
        async () =>
            new Map((await legCache.get()).map((leg) => [legKey(leg), leg])),
    );

    const volumeCache = new FreshCache<VolumeSignals | undefined>(
        VOLUME_CACHE_MS,
        async () => decodeVolumeSignals(await redis.get(VolumeSignalsKey)),
    );

    const quoteCache = new FreshCache<Map<string, OpportunityQuote>>(
        QUOTE_CACHE_MS,
        loadQuotes,
    );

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

    async function loadLegs(): Promise<SignalLeg[]> {
        const stored = await readStoredLegs();

        if (stored.length === 0) return [];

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
                    id: cryptocurrency.id,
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

            if (!buyExchange || !sellExchange || !coin) continue;

            const route: OpportunityRouteKey = `${buyExchange.baseCurrency}-${sellExchange.baseCurrency}`;

            legs.push({ ...leg, route, buyExchange, sellExchange, coin });
        }

        return legs;
    }

    async function loadQuotes(): Promise<Map<string, OpportunityQuote>> {
        const entries = await redis.hgetall(OpportunityQuotesKey);
        const quotes = new Map<string, OpportunityQuote>();

        for (const [field, value] of Object.entries(entries)) {
            const quote = decodeQuote(field, value);

            if (quote) quotes.set(field, quote);
        }

        return quotes;
    }
}
