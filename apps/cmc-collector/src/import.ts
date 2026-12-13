import { formatEdenError, lister } from "@arbitrator/sdk";

import { UNMAPPED_CHAIN } from "./config";
import type { Snapshot } from "./types";

/**
 * Every lister call resolves to Eden's `{ data, error }` result. `must` unwraps
 * it and turns a failed call into a thrown error.
 */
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
    /**
     * Delist markets that are in lister but absent from the snapshot, for the
     * exchanges the snapshot covers. Delisting deletes the market (cascading
     * its chain links). Default true; the Pintu and Mobee scans turn it off unless
     * `--prune`, because a ticker it could not resolve must not delist a real
     * market.
     */
    delistMissing?: boolean;
    /** Log the diff without writing anything. */
    dryRun?: boolean;
    /**
     * Link newly listed markets to the placeholder `UNMPD` chain. Default true.
     * Existing markets are never given a placeholder: their chain links belong
     * to whoever mapped them.
     */
    unmappedChain?: boolean;
    /**
     * After delisting, delete cryptocurrencies that no longer have a market on
     * any exchange. Only the Indodax scan (and `--pintu`/`--mobee --prune`) enable this:
     * a coin still listed elsewhere is kept.
     */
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
        /**
         * `false` when the exchange suspended a listing lister still trades.
         * Never `true`: a disabled market may have been disabled by hand, so
         * re-enabling it is always the user's call, never an import's.
         */
        tradeEnabled?: false;
        /** The exchange trades it but lister has it disabled; left disabled. */
        keptDisabled?: true;
        /**
         * Set when the scraped ticker differs from lister's. Reported, never
         * applied: the stored symbol may be a manual correction.
         */
        symbolDrift?: string;
    }>;
    /** In lister but gone from the exchange, with no real chain: deleted. */
    delist: ExistingMarket[];
    /**
     * In lister but gone from the exchange, and mapped to a real chain. Never
     * deleted (that would cascade the mapping away, and a relist would come
     * back on `UNMPD`): kept, with trading disabled.
     */
    retire: ExistingMarket[];
};

/**
 * Diff lister's markets for the snapshot's exchanges against the snapshot.
 *
 * A listing that already exists is the user's: the exchange can only disable
 * its trading (a suspension), never re-enable it, and nothing about it is
 * removed or reset. Only listings missing from lister are created. A listing
 * missing from the exchange is delisted only while it has no real chain
 * (`mappedMarketIds`); a mapped one is retired (kept, trading disabled).
 */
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

/**
 * Reconcile a locally scraped snapshot into the lister through its HTTP API.
 *
 * The snapshot is the source of truth for which listings exist on the
 * exchanges it covers, but not for how an existing listing is mapped:
 * - missing exchanges/coins are created; renamed exchanges, changed logos and
 *   changed CMC ids are updated;
 * - a new listing (no lister market yet) is created and, with `unmappedChain`,
 *   linked to the placeholder `UNMPD` chain so routes can be built before real
 *   chains are mapped;
 * - an existing listing is the user's. The exchange can disable its trading
 *   (a suspension) but an import never re-enables a disabled market; its chain
 *   links and `exchangeSymbol` are left as they are, so a user who replaced
 *   `UNMPD` with real chains keeps them. A ticker rename is reported as a
 *   warning;
 * - a listing the exchange no longer has is delisted (deleted, cascading its
 *   chain links), unless `delistMissing` is off — but only while it has no real
 *   chain. A market mapped to a real chain is kept with trading disabled, so a
 *   relist finds it again instead of coming back on `UNMPD`;
 * - Indodax's coin-wide maintenance state is the one exception that writes to
 *   existing chain links: it toggles `withdrawEnabled`/`depositEnabled`, never
 *   adding or removing a link.
 *
 * Exchanges absent from the snapshot are left untouched, so manually managed
 * venues (and their coins) are never removed by an import.
 */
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
    };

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

    const diff = diffMarkets(
        allMarkets.filter((row) => managedExchangeIds.has(row.exchangeId)),
        desired,
        mappedMarketIds,
    );

    const marketLabel = (market: {
        exchangeId: number;
        cryptocurrencyId: number;
        exchangeSymbol: string;
    }) =>
        `${exchangeSlugById.get(market.exchangeId) ?? market.exchangeId} ` +
        `${market.exchangeSymbol} (coin:${market.cryptocurrencyId})`;

    // Indodax does not expose per-network state: `is_maintenance` is
    // coin-wide, so every chain link of the market shares one state. The
    // flags are applied both ways, which is what lets the scan turn
    // withdrawals back on when maintenance clears.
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

    // Only a new listing gets the placeholder; an existing market with no link
    // is left alone (someone removed UNMPD on purpose). The link is written
    // right after its market, not in a later pass: an import that dies midway
    // must not leave created markets without their placeholder, because the
    // next run sees them as existing and never links them.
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

/**
 * Return the placeholder chain's id, creating it if needed. In a dry-run the
 * chain is not created; a synthetic id is returned instead.
 */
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
