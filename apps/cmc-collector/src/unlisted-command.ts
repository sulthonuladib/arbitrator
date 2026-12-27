import { lister } from "@arbitrator/sdk";

import { type CmcExchangeTarget, EXCHANGE_TARGETS } from "./config";
import { must, pingLister } from "./import";
import { fetchMarketPairs, type NormalizedMarketPair } from "./market-pairs";
import { isTokenizedStock } from "./tokenized-stock";

export type UnlistedCommandOptions = {
    /** Restrict the check to these exchange slugs. */
    only?: string[];
    /** Print machine-readable JSON instead of lines. */
    json?: boolean;
};

type ExchangeRow = {
    id: number;
    slug: string;
};

type CoinRow = {
    id: number;
    cmcId: number;
    symbol: string;
    name: string;
    slug: string;
};

type MarketRow = {
    exchangeId: number;
    cryptocurrencyId: number;
    exchangeSymbol: string;
};

/** A CMC market lister has no assignment for yet. */
export type UnlistedMarket = {
    exchangeSlug: string;
    ticker: string;
    cmcId: number;
    coinName?: string;
    coinSymbol?: string;
    coinSlug?: string;
};

function upper(value: string | undefined): string {
    return (value ?? "").trim().toUpperCase();
}

async function loadLister(): Promise<{
    exchanges: ExchangeRow[];
    markets: MarketRow[];
    coins: CoinRow[];
}> {
    const [exchangeResult, marketResult, coinResult] = await Promise.all([
        lister.exchange.get({ query: { limit: -1 } }),
        lister.market.get({ query: {} }),
        lister.cryptocurrency.get({ query: { limit: -1 } }),
    ]);

    return {
        exchanges: must("list exchanges", exchangeResult).data.map(
            (exchange) => ({ id: exchange.id, slug: exchange.slug }),
        ),
        markets: must("list markets", marketResult).map((market) => ({
            exchangeId: market.exchangeId,
            cryptocurrencyId: market.cryptocurrencyId,
            exchangeSymbol: market.exchangeSymbol,
        })),
        coins: must("list cryptocurrencies", coinResult).data.map((coin) => ({
            id: coin.id,
            cmcId: coin.cmcId,
            symbol: coin.symbol,
            name: coin.name,
            slug: coin.slug,
        })),
    };
}

/** Compare one CMC venue's pairs against lister's assignments for that venue. */
export function findUnlistedPairs(input: {
    exchangeSlug: string;
    pairs: readonly NormalizedMarketPair[];
    listerData: {
        exchanges: readonly ExchangeRow[];
        markets: readonly MarketRow[];
        coins: readonly CoinRow[];
    };
}): UnlistedMarket[] {
    const { exchangeSlug, pairs, listerData } = input;

    const exchange = listerData.exchanges.find(
        (item) => item.slug === exchangeSlug,
    );

    const coinById = new Map(listerData.coins.map((coin) => [coin.id, coin]));

    const venueMarkets =
        exchange === undefined
            ? []
            : listerData.markets.filter(
                  (market) => market.exchangeId === exchange.id,
              );

    const assignedCmcIds = new Set<number>();
    const assignedTickers = new Set<string>();

    for (const market of venueMarkets) {
        const coin = coinById.get(market.cryptocurrencyId);

        if (coin) assignedCmcIds.add(coin.cmcId);

        assignedTickers.add(upper(market.exchangeSymbol));
    }

    const unlisted: UnlistedMarket[] = [];

    for (const pair of pairs) {
        const ticker = upper(pair.exchangeSymbol);

        if (assignedCmcIds.has(pair.baseCurrencyId)) continue;

        if (assignedTickers.has(ticker)) continue;

        // Tokenized stocks/ETFs are not coins: never reported as unlisted.
        if (isTokenizedStock(pair.baseCurrencyName, pair.baseCurrencySlug)) {
            continue;
        }

        const item: UnlistedMarket = {
            exchangeSlug,
            ticker,
            cmcId: pair.baseCurrencyId,
        };

        if (pair.baseCurrencyName) item.coinName = pair.baseCurrencyName;

        if (pair.baseCurrencySlug) item.coinSlug = pair.baseCurrencySlug;

        unlisted.push(item);
    }

    return unlisted;
}

/** Print CMC-listed markets that lister has not assigned yet. */
export async function runUnlisted(
    options: UnlistedCommandOptions,
): Promise<void> {
    await pingLister();

    const listerData = await loadLister();

    const cmcTargets = EXCHANGE_TARGETS.filter(
        (target): target is CmcExchangeTarget => target.source === "cmc",
    );

    const only =
        options.only && options.only.length > 0
            ? new Set(options.only)
            : undefined;

    const targets = cmcTargets.filter((target) => {
        const slug = target.slug === "gate-io" ? "gate" : target.slug;

        return !only || only.has(slug) || only.has(target.slug);
    });

    console.log(
        `checking ${targets.length} CMC venues against lister ` +
            `(${listerData.markets.length} markets)...`,
    );

    const unlisted: UnlistedMarket[] = [];
    const failed: Array<{ slug: string; message: string }> = [];

    for (const target of targets) {
        const slug = target.slug === "gate-io" ? "gate" : target.slug;

        try {
            const page = await fetchMarketPairs(
                target.slug,
                target.quoteCurrencyId,
            );

            unlisted.push(
                ...findUnlistedPairs({
                    exchangeSlug: slug,
                    pairs: page.pairs,
                    listerData,
                }),
            );
        } catch (cause) {
            const message =
                cause instanceof Error ? cause.message : String(cause);

            failed.push({ slug, message });
        }
    }

    for (const failure of failed) {
        console.warn(`  ${failure.slug}: failed (${failure.message})`);
    }

    if (options.json) {
        process.stdout.write(`${JSON.stringify(unlisted, null, 2)}\n`);

        return;
    }

    const byExchange = new Map<string, UnlistedMarket[]>();

    for (const item of unlisted) {
        const bucket = byExchange.get(item.exchangeSlug) ?? [];
        bucket.push(item);
        byExchange.set(item.exchangeSlug, bucket);
    }

    console.log(`unlisted on CMC (not assigned in lister): ${unlisted.length}`);

    for (const [slug, items] of [...byExchange].sort((a, b) =>
        a[0].localeCompare(b[0]),
    )) {
        console.log(`  ${slug} (${items.length})`);

        for (const item of items) {
            const coin = item.coinName
                ? ` ${item.coinName} (${item.coinSlug ?? item.cmcId})`
                : "";

            console.log(`    ${item.ticker.padEnd(14)} ${item.cmcId}${coin}`);
        }
    }
}
