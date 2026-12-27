import { formatEdenError, lister } from "@arbitrator/sdk";

import { UNMAPPED_CHAIN } from "./config";
import type { Snapshot } from "./types";

type Outcome<T> = { data: T | null; error: unknown };

export function must<T>(label: string, result: Outcome<T>): T {
    if (result.error) {
        throw new Error(`${label}: ${formatEdenError(result.error)}`);
    }

    if (result.data === null) {
        throw new Error(`${label}: lister returned no data`);
    }

    return result.data;
}

type ExchangeUpdatePayload = NonNullable<
    Parameters<ReturnType<typeof lister.exchange>["patch"]>[0]
>;

type CryptocurrencyUpdatePayload = NonNullable<
    Parameters<ReturnType<typeof lister.cryptocurrency>["patch"]>[0]
>;

export type ImportOptions = {
    delistMissing?: boolean;
    /** Log the diff without writing anything. */
    dryRun?: boolean;

    unmappedChain?: boolean;

    pruneOrphanCoins?: boolean;
};

export type ImportSummary = {
    dryRun: boolean;
    exchanges: { created: number; updated: number };
    cryptocurrencies: { created: number; updated: number; removed: number };
    markets: {
        created: number;
        updated: number;
        delisted: number;
        /** Gone from the exchange but mapped to real chains: kept, disabled. */
        retired: number;
        /** Trading on the exchange but disabled in lister: left disabled. */
        keptDisabled: number;
    };
    chainLinks: { created: number; updated: number };
    warnings: string[];
    /** Live-verified pairs CMC does not list yet (left for manual research). */
    unlisted: Array<{
        exchangeSlug: string;
        ticker: string;
        name?: string;
        cmcStatus: "not-on-cmc" | "ambiguous";
    }>;
};

const marketKey = (exchangeId: number, cryptocurrencyId: number) =>
    `${exchangeId}:${cryptocurrencyId}`;

/** The market fields the reconcile reads from a lister row. */
export type ExistingMarket = {
    id: number;
    exchangeId: number;
    cryptocurrencyId: number;
    exchangeSymbol: string;
    tradeEnabled: boolean;
};

/** A snapshot market whose exchange and coin resolved to lister ids. */
export type DesiredMarket = {
    exchangeId: number;
    cryptocurrencyId: number;
    exchangeSymbol: string;
    tradeEnabled: boolean;
};

export type MarketDiff = {
    /** New listings: absent from lister, so they get created (and a chain). */
    create: DesiredMarket[];
    /** Listings both sides know about, with the only change we apply. */
    matched: Array<{
        existing: ExistingMarket;
        desired: DesiredMarket;

        tradeEnabled?: false;
        /** The exchange trades it but lister has it disabled; left disabled. */
        keptDisabled?: true;

        symbolDrift?: string;
    }>;
    /** In lister but gone from the exchange, with no real chain: deleted. */
    delist: ExistingMarket[];

    retire: ExistingMarket[];
};

/**
 * A mapped market (real chain links) that is missing from the snapshot is
 * normally retired, not deleted, so its chain links survive. When the venue
 * was live-verified against its own API, a missing market is truly delisted
 * there and is deleted even if mapped.
 */
export function retireMappedMarketIds(
    markets: readonly ExistingMarket[],
    mappedMarketIds: ReadonlySet<number>,
    liveVerifiedExchangeIds: ReadonlySet<number>,
): Set<number> {
    const marketById = new Map(markets.map((market) => [market.id, market]));
    const retire = new Set<number>();

    for (const marketId of mappedMarketIds) {
        const market = marketById.get(marketId);

        if (market === undefined) continue;

        if (!liveVerifiedExchangeIds.has(market.exchangeId)) {
            retire.add(marketId);
        }
    }

    return retire;
}

export function diffMarkets(
    existing: readonly ExistingMarket[],
    desired: readonly DesiredMarket[],
    mappedMarketIds: ReadonlySet<number> = new Set(),
): MarketDiff {
    const existingByKey = new Map(
        existing.map((row) => [
            marketKey(row.exchangeId, row.cryptocurrencyId),
            row,
        ]),
    );

    const diff: MarketDiff = {
        create: [],
        matched: [],
        delist: [],
        retire: [],
    };

    const seen = new Set<string>();

    for (const market of desired) {
        const key = marketKey(market.exchangeId, market.cryptocurrencyId);

        if (seen.has(key)) continue;
        seen.add(key);

        const row = existingByKey.get(key);

        if (!row) {
            diff.create.push(market);
            continue;
        }

        const entry: MarketDiff["matched"][number] = {
            existing: row,
            desired: market,
        };

        if (row.tradeEnabled && !market.tradeEnabled)
            entry.tradeEnabled = false;

        if (!row.tradeEnabled && market.tradeEnabled) entry.keptDisabled = true;

        if (row.exchangeSymbol !== market.exchangeSymbol) {
            entry.symbolDrift = market.exchangeSymbol;
        }

        diff.matched.push(entry);
    }

    for (const [key, row] of existingByKey) {
        if (seen.has(key)) continue;

        if (mappedMarketIds.has(row.id)) diff.retire.push(row);
        else diff.delist.push(row);
    }

    return diff;
}

function warn(summary: ImportSummary, message: string): void {
    summary.warnings.push(message);
    console.warn(`warn: ${message}`);
}

/** Confirm the lister service is reachable before doing any work. */
export async function pingLister(): Promise<void> {
    must("ping lister", await lister.utility.ping.get());
}

export async function importSnapshot(
    snapshot: Snapshot,
    options: ImportOptions = {},
): Promise<ImportSummary> {
    const {
        delistMissing = true,
        dryRun = false,
        unmappedChain = true,
        pruneOrphanCoins = false,
    } = options;

    const summary: ImportSummary = {
        dryRun,
        exchanges: { created: 0, updated: 0 },
        cryptocurrencies: { created: 0, updated: 0, removed: 0 },
        markets: {
            created: 0,
            updated: 0,
            delisted: 0,
            retired: 0,
            keptDisabled: 0,
        },
        chainLinks: { created: 0, updated: 0 },
        warnings: [],
        unlisted: [],
    };

    if (snapshot.live) {
        for (const item of snapshot.live.unlisted) {
            const entry: ImportSummary["unlisted"][number] = {
                exchangeSlug: item.exchangeSlug,
                ticker: item.ticker,
                cmcStatus: item.cmcStatus,
            };

            if (item.name) entry.name = item.name;

            summary.unlisted.push(entry);
        }
    }

    const affectedExchangeIds = new Set<number>();

    // Dry-runs never insert rows, so newly planned rows get negative synthetic
    // ids to keep the rest of the reconciliation coherent.
    let syntheticId = -1;

    // ---------------------------------------------------------------- exchange
    const existingExchanges = must(
        "list exchanges",
        await lister.exchange.get({ query: { limit: -1 } }),
    ).data;

    const exchangeByCmcId = new Map(existingExchanges.map((e) => [e.cmcId, e]));
    const exchangeBySlug = new Map(existingExchanges.map((e) => [e.slug, e]));
    const exchangeIdBySlug = new Map<string, number>();

    for (const record of snapshot.exchanges) {
        const existing =
            exchangeByCmcId.get(record.cmcId) ??
            exchangeBySlug.get(record.slug);

        if (!existing) {
            console.log(`+ exchange ${record.slug} (cmc:${record.cmcId})`);

            if (dryRun) {
                exchangeIdBySlug.set(record.slug, syntheticId--);
            } else {
                const created = must(
                    `add exchange ${record.slug}`,
                    await lister.exchange.post({
                        cmcId: record.cmcId,
                        name: record.name,
                        slug: record.slug,
                        logo: record.logo,
                        registeredOnCmc: record.registeredOnCmc ?? true,
                        baseCurrency: record.baseCurrency,
                    }),
                );

                exchangeIdBySlug.set(created.slug, created.id);
                affectedExchangeIds.add(created.id);
            }

            summary.exchanges.created += 1;
            continue;
        }

        exchangeIdBySlug.set(record.slug, existing.id);
        affectedExchangeIds.add(existing.id);

        const changes: ExchangeUpdatePayload = {};

        if (existing.name !== record.name) changes.name = record.name;

        if (existing.slug !== record.slug) changes.slug = record.slug;

        if (existing.logo !== record.logo) changes.logo = record.logo;

        if (existing.cmcId !== record.cmcId) changes.cmcId = record.cmcId;

        if (existing.baseCurrency !== record.baseCurrency) {
            changes.baseCurrency = record.baseCurrency;
        }

        const registeredOnCmc = record.registeredOnCmc ?? true;

        if (existing.registeredOnCmc !== registeredOnCmc) {
            changes.registeredOnCmc = registeredOnCmc;
        }

        if (Object.keys(changes).length > 0) {
            console.log(
                `~ exchange ${record.slug} (${Object.keys(changes).join(", ")})`,
            );

            if (!dryRun) {
                must(
                    `update exchange ${record.slug}`,
                    await lister.exchange({ id: existing.id }).patch(changes),
                );
            }

            summary.exchanges.updated += 1;
        }
    }

    // --------------------------------------------------------- cryptocurrency
    const existingCoins = must(
        "list cryptocurrencies",
        await lister.cryptocurrency.get({ query: { limit: -1 } }),
    ).data;

    const coinByCmcId = new Map(
        existingCoins.map((coin) => [coin.cmcId, coin]),
    );

    const coinBySlug = new Map(existingCoins.map((coin) => [coin.slug, coin]));
    const coinById = new Map(existingCoins.map((coin) => [coin.id, coin]));

    // Seeded from lister so markets resolve even when a snapshot omits the
    // coin row (the Indodax scan relies on this).
    const coinIdByCmcId = new Map<number, number>(
        existingCoins.map((coin) => [coin.cmcId, coin.id]),
    );

    for (const record of snapshot.cryptocurrencies) {
        const existing =
            coinByCmcId.get(record.cmcId) ?? coinBySlug.get(record.slug);

        if (!existing) {
            console.log(
                `+ cryptocurrency ${record.slug} (cmc:${record.cmcId})`,
            );

            if (dryRun) {
                coinIdByCmcId.set(record.cmcId, syntheticId--);
            } else {
                const created = must(
                    `add cryptocurrency ${record.slug}`,
                    await lister.cryptocurrency.post({
                        cmcId: record.cmcId,
                        name: record.name,
                        symbol: record.symbol,
                        slug: record.slug,
                        logo: record.logo,
                    }),
                );

                coinIdByCmcId.set(created.cmcId, created.id);
            }

            summary.cryptocurrencies.created += 1;
            continue;
        }

        coinIdByCmcId.set(record.cmcId, existing.id);

        const changes: CryptocurrencyUpdatePayload = {};

        if (existing.name !== record.name) changes.name = record.name;

        if (existing.symbol !== record.symbol) changes.symbol = record.symbol;

        if (existing.slug !== record.slug) changes.slug = record.slug;

        if (existing.cmcId !== record.cmcId) changes.cmcId = record.cmcId;

        if (Object.keys(changes).length > 0) {
            console.log(
                `~ cryptocurrency ${record.slug} (${Object.keys(changes).join(", ")})`,
            );

            if (!dryRun) {
                must(
                    `update cryptocurrency ${record.slug}`,
                    await lister
                        .cryptocurrency({ id: existing.id })
                        .patch(changes),
                );
            }

            summary.cryptocurrencies.updated += 1;
        }
    }

    // ----------------------------------------------------------------- market
    const managedExchangeIds = new Set(exchangeIdBySlug.values());

    const allMarkets = must(
        "list markets",
        await lister.market.get({ query: {} }),
    );

    const exchangeSlugById = new Map(
        [...exchangeIdBySlug].map(([slug, id]) => [id, slug]),
    );

    const desired: DesiredMarket[] = [];

    for (const record of snapshot.markets) {
        const exchangeId = exchangeIdBySlug.get(record.exchangeSlug);

        if (!exchangeId) {
            warn(summary, `unknown exchange ${record.exchangeSlug}`);
            continue;
        }

        const cryptocurrencyId = coinIdByCmcId.get(record.cryptocurrencyCmcId);

        if (!cryptocurrencyId) {
            warn(
                summary,
                `unknown cryptocurrency cmc:${record.cryptocurrencyCmcId} for ${record.exchangeSlug}`,
            );
            continue;
        }

        desired.push({
            exchangeId,
            cryptocurrencyId,
            exchangeSymbol: record.exchangeSymbol,
            tradeEnabled: record.tradeEnabled,
        });
    }

    // A market with any chain besides the `UNMPD` placeholder has been mapped
    // by hand. It is never deleted: that would cascade the mapping away.
    const unmappedChainIdNow = await findChainId(UNMAPPED_CHAIN.code);

    const mappedMarketIds = new Set(
        must("list chain links", await lister["chain-link"].get({ query: {} }))
            .filter((link) => link.chainId !== unmappedChainIdNow)
            .map((link) => link.marketId),
    );

    // When a venue was live-verified against its own API, anything missing
    // from the snapshot is truly delisted there: delete the assignment even
    // when it was mapped to real chains. Without live verification a missing
    // mapped market is still only retired (CDC lag can hide live pairs).
    const liveVerifiedSlugs = new Set<string>();

    for (const exchange of snapshot.live?.exchanges ?? []) {
        if (exchange.status === "ok") liveVerifiedSlugs.add(exchange.slug);
    }

    const liveVerifiedExchangeIds = new Set<number>();

    for (const [slug, id] of exchangeIdBySlug) {
        if (liveVerifiedSlugs.has(slug)) liveVerifiedExchangeIds.add(id);
    }

    const retireMappedIds = retireMappedMarketIds(
        allMarkets,
        mappedMarketIds,
        liveVerifiedExchangeIds,
    );

    const diff = diffMarkets(
        allMarkets.filter((row) => managedExchangeIds.has(row.exchangeId)),
        desired,
        retireMappedIds,
    );

    const marketLabel = (market: {
        exchangeId: number;
        cryptocurrencyId: number;
        exchangeSymbol: string;
    }) =>
        `${exchangeSlugById.get(market.exchangeId) ?? market.exchangeId} ` +
        `${market.exchangeSymbol} (coin:${market.cryptocurrencyId})`;

    const chainStateByKey = new Map<
        string,
        { withdrawEnabled: boolean; depositEnabled: boolean }
    >();

    for (const record of snapshot.markets) {
        if (record.chainSuspended === undefined) continue;
        const exchangeId = exchangeIdBySlug.get(record.exchangeSlug);
        const cryptocurrencyId = coinIdByCmcId.get(record.cryptocurrencyCmcId);

        if (exchangeId === undefined || cryptocurrencyId === undefined)
            continue;
        chainStateByKey.set(marketKey(exchangeId, cryptocurrencyId), {
            withdrawEnabled: !record.chainSuspended,
            depositEnabled:
                !record.chainSuspended && (record.depositEnabled ?? true),
        });
    }

    const unmappedChainId =
        unmappedChain && diff.create.length > 0
            ? await ensureUnmappedChain(dryRun)
            : undefined;

    const marketIdByKey = new Map<string, number>();
    /** Markets created in this run: their links already carry the chain state. */
    const newMarketIds = new Set<number>();

    for (const market of diff.create) {
        const key = marketKey(market.exchangeId, market.cryptocurrencyId);
        console.log(`+ market ${marketLabel(market)}`);

        let marketId: number;

        if (dryRun) {
            marketId = syntheticId--;
        } else {
            const created = must(
                `assign market ${marketLabel(market)}`,
                await lister.market.assign.post({
                    exchangeId: market.exchangeId,
                    cryptocurrencyId: market.cryptocurrencyId,
                    exchangeSymbol: market.exchangeSymbol,
                    tradeEnabled: market.tradeEnabled,
                }),
            );

            marketId = created.id;
        }

        marketIdByKey.set(key, marketId);
        newMarketIds.add(marketId);
        summary.markets.created += 1;

        if (unmappedChainId !== undefined) {
            const state = chainStateByKey.get(key);
            const withdrawEnabled = state?.withdrawEnabled ?? true;
            const depositEnabled = state?.depositEnabled ?? true;
            console.log(
                `+ chain link ${UNMAPPED_CHAIN.code} -> market ${marketId} ` +
                    `(dep:${depositEnabled} wd:${withdrawEnabled})`,
            );

            if (!dryRun) {
                must(
                    `add chain link for market ${marketId}`,
                    await lister["chain-link"].post({
                        marketId,
                        chainId: unmappedChainId,
                        withdrawEnabled,
                        depositEnabled,
                    }),
                );
            }

            summary.chainLinks.created += 1;
        }
    }

    for (const entry of diff.matched) {
        const { existing } = entry;
        marketIdByKey.set(
            marketKey(existing.exchangeId, existing.cryptocurrencyId),
            existing.id,
        );

        if (entry.symbolDrift !== undefined) {
            warn(
                summary,
                `market ${marketLabel(existing)} is listed as ` +
                    `${entry.symbolDrift} on the exchange; kept ${existing.exchangeSymbol}`,
            );
        }

        if (entry.keptDisabled) summary.markets.keptDisabled += 1;

        if (entry.tradeEnabled === undefined) continue;

        console.log(
            `~ market ${marketLabel(existing)} trade ${existing.tradeEnabled} -> ${entry.tradeEnabled}`,
        );

        if (!dryRun) {
            must(
                `update market ${marketLabel(existing)}`,
                await lister.market.patch({
                    exchangeId: existing.exchangeId,
                    cryptocurrencyId: existing.cryptocurrencyId,
                    tradeEnabled: entry.tradeEnabled,
                }),
            );
        }

        summary.markets.updated += 1;
    }

    // Listings lister has but the exchange no longer does.
    const removedMarkets: Array<{ id: number; cryptocurrencyId: number }> = [];

    if (delistMissing) {
        for (const row of diff.delist) {
            console.log(`- market ${marketLabel(row)} delisted`);

            if (!dryRun) {
                must(
                    `delist market ${marketLabel(row)}`,
                    await lister.market.unassign.post({
                        exchangeId: row.exchangeId,
                        cryptocurrencyId: row.cryptocurrencyId,
                    }),
                );
            }

            removedMarkets.push({
                id: row.id,
                cryptocurrencyId: row.cryptocurrencyId,
            });
            summary.markets.delisted += 1;
        }

        for (const row of diff.retire) {
            if (!row.tradeEnabled) continue;
            console.log(
                `~ market ${marketLabel(row)} gone from the exchange; kept ` +
                    `(mapped to real chains), trade true -> false`,
            );

            if (!dryRun) {
                must(
                    `disable market ${marketLabel(row)}`,
                    await lister.market.patch({
                        exchangeId: row.exchangeId,
                        cryptocurrencyId: row.cryptocurrencyId,
                        tradeEnabled: false,
                    }),
                );
            }

            summary.markets.retired += 1;
        }
    }

    // A coin removed from its last exchange has no markets left. Only the
    // Indodax scan opts into this; coins still listed elsewhere are kept.
    if (pruneOrphanCoins && removedMarkets.length > 0) {
        const removedMarketIds = new Set(removedMarkets.map((row) => row.id));

        const stillAssigned = new Set(
            allMarkets
                .filter((row) => !removedMarketIds.has(row.id))
                .map((row) => row.cryptocurrencyId),
        );

        // Markets created earlier in this run are not in `allMarkets` yet.
        for (const record of snapshot.markets) {
            const cryptocurrencyId = coinIdByCmcId.get(
                record.cryptocurrencyCmcId,
            );

            if (cryptocurrencyId !== undefined) {
                stillAssigned.add(cryptocurrencyId);
            }
        }

        const candidates = new Set(
            removedMarkets.map((row) => row.cryptocurrencyId),
        );

        for (const cryptocurrencyId of candidates) {
            if (stillAssigned.has(cryptocurrencyId)) continue;

            const coin = coinById.get(cryptocurrencyId);
            const label = `${coin?.slug ?? cryptocurrencyId} (cmc:${coin?.cmcId ?? "?"})`;

            if (dryRun) {
                console.log(`- cryptocurrency ${label}`);
                summary.cryptocurrencies.removed += 1;
                continue;
            }

            const result = await lister
                .cryptocurrency({ id: cryptocurrencyId })
                .delete();

            // An orphan can still be referenced by an opportunity row; lister
            // rejects the delete with a foreign-key error, so keep the coin.
            if (result.error || result.data === null) {
                warn(
                    summary,
                    `kept cryptocurrency ${label}: ${formatEdenError(
                        result.error ?? "lister returned no data",
                    )}`,
                );
                continue;
            }

            console.log(`- cryptocurrency ${label}`);
            summary.cryptocurrencies.removed += 1;
        }
    }

    // -------------------------------------------------------------- chain link
    if (marketIdByKey.size > 0) {
        const chainStateByMarketId = new Map<
            number,
            { withdrawEnabled: boolean; depositEnabled: boolean }
        >();

        for (const [key, state] of chainStateByKey) {
            const marketId = marketIdByKey.get(key);

            if (marketId !== undefined)
                chainStateByMarketId.set(marketId, state);
        }

        if (chainStateByMarketId.size > 0) {
            const existingLinks = must(
                "list chain links",
                await lister["chain-link"].get({ query: {} }),
            );

            for (const link of existingLinks) {
                // Links of markets created above already carry the state.
                if (newMarketIds.has(link.marketId)) continue;
                const state = chainStateByMarketId.get(link.marketId);

                if (!state) continue;

                if (
                    link.withdrawEnabled === state.withdrawEnabled &&
                    link.depositEnabled === state.depositEnabled
                ) {
                    continue;
                }

                console.log(
                    `~ chain link ${link.id} -> market ${link.marketId} ` +
                        `(dep:${state.depositEnabled} wd:${state.withdrawEnabled})`,
                );

                if (!dryRun) {
                    must(
                        `update chain link ${link.id}`,
                        await lister["chain-link"]({ id: link.id }).patch({
                            withdrawEnabled: state.withdrawEnabled,
                            depositEnabled: state.depositEnabled,
                        }),
                    );
                }

                summary.chainLinks.updated += 1;
            }
        }
    }

    return summary;
}

/** The id of the chain with this code, if lister has one (read-only). */
async function findChainId(code: string): Promise<number | undefined> {
    const chains = must(
        "list chains",
        await lister.chain.get({ query: { limit: -1 } }),
    ).data;

    return chains.find((chain) => chain.code === code)?.id;
}

async function ensureUnmappedChain(
    dryRun: boolean,
): Promise<number | undefined> {
    const chains = must(
        "list chains",
        await lister.chain.get({ query: { limit: -1 } }),
    ).data;

    const existing = chains.find((chain) => chain.code === UNMAPPED_CHAIN.code);

    if (existing) return existing.id;

    if (dryRun) return -1;

    const created = must(
        `add chain ${UNMAPPED_CHAIN.code}`,
        await lister.chain.post({
            name: UNMAPPED_CHAIN.name,
            code: UNMAPPED_CHAIN.code,
        }),
    );

    return created.id;
}
