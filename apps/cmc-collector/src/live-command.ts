import { lister } from "@arbitrator/sdk";

import { coinLogoUrl } from "./cmc";
import { importSnapshot, must, pingLister } from "./import";
import {
    diffLiveAgainstLister,
    type ListerIndex,
    type LiveScanSnapshot,
    mergeTrackerEntries,
    readNewListingsTracker,
    renderLiveReport,
    scanLiveExchanges,
    unlistedTrackerEntries,
    updateNewListingsTracker,
    writeLiveScan,
    writeNewListingsTracker,
} from "./live-track";
import { fetchActiveCoinMap } from "./metadata";
import type {
    CryptocurrencySnapshot,
    ExchangeSnapshot,
    MarketSnapshot,
    Snapshot,
    SnapshotLive,
    SnapshotUnlistedPair,
} from "./types";

export type LiveCommandOptions = {
    dryRun: boolean;
    unmappedChain: boolean;
    dataDir: string;
};

type ExchangeRow = {
    id: number;
    cmcId: number;
    name: string;
    slug: string;
    logo: string;
    registeredOnCmc: boolean;
    baseCurrency: "usdt" | "idr";
};

async function loadListerIndex(): Promise<{
    exchanges: ExchangeRow[];
    index: ListerIndex;
}> {
    const [exchangeResult, marketResult, coinResult] = await Promise.all([
        lister.exchange.get({ query: { limit: -1 } }),
        lister.market.get({ query: {} }),
        lister.cryptocurrency.get({ query: { limit: -1 } }),
    ]);

    const exchanges = must("list exchanges", exchangeResult).data;

    const markets = must("list markets", marketResult);

    const coins = must("list cryptocurrencies", coinResult).data;

    return {
        exchanges: exchanges.map((exchange) => ({
            id: exchange.id,
            cmcId: exchange.cmcId,
            name: exchange.name,
            slug: exchange.slug,
            logo: exchange.logo,
            registeredOnCmc: exchange.registeredOnCmc,
            baseCurrency: exchange.baseCurrency,
        })),
        index: {
            exchangeIdBySlug: new Map(
                exchanges.map((exchange) => [exchange.slug, exchange.id]),
            ),
            markets: markets.map((market) => ({
                id: market.id,
                exchangeId: market.exchangeId,
                cryptocurrencyId: market.cryptocurrencyId,
                exchangeSymbol: market.exchangeSymbol,
                tradeEnabled: market.tradeEnabled,
            })),
            coins: coins.map((coin) => ({
                id: coin.id,
                cmcId: coin.cmcId,
                symbol: coin.symbol,
                name: coin.name,
                slug: coin.slug,
            })),
        },
    };
}

function upper(value: string | undefined): string {
    return (value ?? "").trim().toUpperCase();
}

type BuildSnapshotInput = {
    live: LiveScanSnapshot;
    exchanges: readonly ExchangeRow[];
    lister: ListerIndex;
};

/** Build the import snapshot from a live scan, plus the unresolved tracker data. */
function buildLiveSnapshot(input: BuildSnapshotInput): Snapshot {
    const { live, exchanges, lister } = input;

    const exchangeBySlug = new Map(
        exchanges.map((exchange) => [exchange.slug, exchange]),
    );

    const coinById = new Map(lister.coins.map((coin) => [coin.id, coin]));

    const listerCmcIds = new Set(lister.coins.map((coin) => coin.cmcId));

    const snapshotExchanges: ExchangeSnapshot[] = [];
    const markets: MarketSnapshot[] = [];
    const cryptocurrencies = new Map<number, CryptocurrencySnapshot>();
    const unlisted: SnapshotUnlistedPair[] = [];
    const liveExchanges: SnapshotLive["exchanges"] = [];

    for (const scan of live.exchanges) {
        const exchange = exchangeBySlug.get(scan.slug);

        if (!exchange) continue;

        if (scan.status !== "ok") {
            liveExchanges.push({
                slug: scan.slug,
                quoteCurrencyId: scan.quoteCurrencyId,
                status: "error",
                livePairs: 0,
                message: scan.message,
            });
            continue;
        }

        snapshotExchanges.push({
            cmcId: exchange.cmcId,
            name: exchange.name,
            slug: exchange.slug,
            logo: exchange.logo,
            baseCurrency: exchange.baseCurrency,
            registeredOnCmc: exchange.registeredOnCmc,
        });

        const existingMarkets = lister.markets.filter(
            (market) => market.exchangeId === exchange.id,
        );

        const matchedMarkets = new Set<number>();

        for (const pair of scan.pairs) {
            // Tokenized stocks/ETFs are not coins: never imported or matched,
            // so an old assignment to one is treated as missing and delisted.
            if (pair.kind === "stock") continue;

            const matched = existingMarkets.find((market) => {
                const coin = coinById.get(market.cryptocurrencyId);
                const ticker = upper(pair.exchangeSymbol);

                if (upper(market.exchangeSymbol) === ticker) return true;

                if (coin && upper(coin.symbol) === ticker) return true;

                if (pair.cmc && coin && pair.cmc.id === coin.cmcId) {
                    return true;
                }

                return false;
            });

            if (matched) {
                matchedMarkets.add(matched.id);

                const coin = coinById.get(matched.cryptocurrencyId);

                if (!coin) continue;

                markets.push({
                    exchangeCmcId: exchange.cmcId,
                    exchangeSlug: exchange.slug,
                    cryptocurrencyCmcId: coin.cmcId,
                    exchangeSymbol: matched.exchangeSymbol,
                    quoteCurrencyId: pair.quoteCurrencyId,
                    tradeEnabled: pair.tradeEnabled,
                });

                continue;
            }

            // Only tokens become new listings; leveraged tokens and tokenized
            // stocks are venue products, not new coins to research.
            if (pair.kind !== "token") continue;

            if (!pair.tradeEnabled) continue;

            if (pair.cmc) {
                markets.push({
                    exchangeCmcId: exchange.cmcId,
                    exchangeSlug: exchange.slug,
                    cryptocurrencyCmcId: pair.cmc.id,
                    exchangeSymbol: upper(pair.exchangeSymbol),
                    quoteCurrencyId: pair.quoteCurrencyId,
                    tradeEnabled: true,
                });

                if (!listerCmcIds.has(pair.cmc.id)) {
                    cryptocurrencies.set(pair.cmc.id, {
                        cmcId: pair.cmc.id,
                        name: pair.cmc.name,
                        symbol: pair.cmc.symbol,
                        slug: pair.cmc.slug,
                        logo: coinLogoUrl(pair.cmc.id),
                    });
                }

                continue;
            }

            const item: SnapshotUnlistedPair = {
                exchangeSlug: exchange.slug,
                ticker: upper(pair.exchangeSymbol),
                kind: pair.kind,
                quoteCurrencyId: pair.quoteCurrencyId,
                cmcStatus: pair.cmcCandidates > 1 ? "ambiguous" : "not-on-cmc",
                cmcCandidates: pair.cmcCandidates,
            };

            if (pair.name) item.name = pair.name;

            unlisted.push(item);
        }

        liveExchanges.push({
            slug: scan.slug,
            quoteCurrencyId: scan.quoteCurrencyId,
            status: "ok",
            livePairs: scan.pairs.length,
        });
    }

    const liveInfo: SnapshotLive = {
        scannedAt: live.scannedAt,
        exchanges: liveExchanges,
        missing: [],
        unlisted,
    };

    return {
        scrapedAt: new Date().toISOString(),
        source: "exchange-live-api",
        exchanges: snapshotExchanges,
        cryptocurrencies: [...cryptocurrencies.values()],
        markets,
        live: liveInfo,
    };
}

/** Scan each exchange's own API, import new CMC listings, delist gone ones. */
export async function runLive(options: LiveCommandOptions): Promise<void> {
    await pingLister();

    console.log("scanning exchange APIs...");

    const [coinMap, before] = await Promise.all([
        fetchActiveCoinMap(),
        loadListerIndex(),
    ]);

    const live = await scanLiveExchanges(coinMap);

    const preDiff = diffLiveAgainstLister(live, before.index);

    const previousTracker = await readNewListingsTracker(options.dataDir);

    const preUpdate = updateNewListingsTracker(
        previousTracker,
        live,
        preDiff,
        before.index,
    );

    const snapshot = buildLiveSnapshot({
        live,
        exchanges: before.exchanges,
        lister: before.index,
    });

    const summary = await importSnapshot(snapshot, {
        dryRun: options.dryRun,
        unmappedChain: options.unmappedChain,
        pruneOrphanCoins: false,
    });

    const after = options.dryRun ? before : await loadListerIndex();

    const postDiff = diffLiveAgainstLister(live, after.index);

    const postUpdate = updateNewListingsTracker(
        preUpdate.tracker,
        live,
        postDiff,
        after.index,
    );

    process.stdout.write(renderLiveReport(live, preDiff, postUpdate));

    if (!options.dryRun) {
        await writeLiveScan(options.dataDir, live);
        await writeNewListingsTracker(options.dataDir, postUpdate.tracker);
    }

    printLiveSummary(summary);

    if (postUpdate.pending.length > 0) {
        console.log(
            `pending research (not on CMC): ${postUpdate.pending.length} — see ` +
                `${options.dataDir}/new-listings.json`,
        );
    }
}

/** Persist the unlisted entries from a snapshot's live check into the tracker. */
export async function writeSnapshotUnlistedTracker(
    dataDir: string,
    snapshot: Snapshot,
): Promise<void> {
    if (!snapshot.live) return;

    const entries = unlistedTrackerEntries(snapshot.live.unlisted);

    if (entries.length === 0) return;

    const previous = await readNewListingsTracker(dataDir);

    await writeNewListingsTracker(
        dataDir,
        mergeTrackerEntries(previous, entries),
    );
}

function printLiveSummary(summary: Awaited<ReturnType<typeof importSnapshot>>) {
    const prefix = summary.dryRun ? "[dry-run] " : "";

    console.log(`${prefix}live scan complete.`);
    console.log(
        `${prefix}markets:    +${summary.markets.created} ` +
            `delisted:${summary.markets.delisted} ` +
            `retired:${summary.markets.retired} ` +
            `updated:${summary.markets.updated}`,
    );
    console.log(
        `${prefix}coins:      +${summary.cryptocurrencies.created} ` +
            `~${summary.cryptocurrencies.updated}`,
    );

    if (summary.unlisted.length > 0) {
        console.log(
            `${prefix}not on CMC: ${summary.unlisted.length} ` +
                `(left for manual research)`,
        );
    }
}
