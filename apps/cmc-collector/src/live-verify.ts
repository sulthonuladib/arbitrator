import { coinLogoUrl } from "./cmc";
import {
    fetchLiveExchangePairs,
    LIVE_EXCHANGE_TARGETS,
    type LiveExchangePair,
    type LiveExchangeTarget,
} from "./exchange-api";
import type { CoinMapEntry } from "./metadata";
import { isTokenizedStock } from "./tokenized-stock";
import type {
    CryptocurrencySnapshot,
    ExchangeSnapshot,
    MarketSnapshot,
    Snapshot,
    SnapshotLive,
    SnapshotLiveExchange,
    SnapshotUnlistedPair,
} from "./types";

function upper(value: string | undefined): string {
    return (value ?? "").trim().toUpperCase();
}

/** Slugs are lower-case; comparing them through `upper` keeps mixed-case input safe. */
function slugKey(value: string | undefined): string {
    return (value ?? "").trim().toLowerCase();
}

type CoinsBySymbol = ReadonlyMap<string, readonly CoinMapEntry[]>;

function buildCoinsBySymbol(
    coinMap: readonly CoinMapEntry[],
): Map<string, CoinMapEntry[]> {
    const bySymbol = new Map<string, CoinMapEntry[]>();

    for (const coin of coinMap) {
        const symbol = upper(coin.symbol);

        if (!symbol) continue;

        const bucket = bySymbol.get(symbol) ?? [];
        bucket.push(coin);
        bySymbol.set(symbol, bucket);
    }

    return bySymbol;
}

type LivePairMatch = {
    pair: LiveExchangePair;
    cmc?: CoinMapEntry;
    cmcCandidates: number;
    /** Tokenized stock/ETF: never a new coin to import or research. */
    stock: boolean;
};

/**
 * The CMC coin a live pair maps to: a venue ticker with exactly one active CMC
 * coin maps. Tokenized stocks/ETFs are not coins: a pair whose venue name or
 * matched CMC coin carries a tokenized-stock marker is classified as `stock`
 * so it is never reported as a new listing.
 */
function resolvePairCmc(
    pair: LiveExchangePair,
    coinsBySymbol: CoinsBySymbol,
): Pick<LivePairMatch, "cmc" | "cmcCandidates" | "stock"> {
    const candidates = coinsBySymbol.get(upper(pair.exchangeSymbol)) ?? [];

    if (candidates.length === 1) {
        const cmc = candidates[0];

        const stock =
            isTokenizedStock(cmc?.name, cmc?.slug) ||
            isTokenizedStock(pair.name) ||
            pair.kind === "stock";

        if (stock) return { cmcCandidates: 1, stock: true };

        return { cmc, cmcCandidates: 1, stock: false };
    }

    return {
        cmcCandidates: candidates.length,
        stock: isTokenizedStock(pair.name) || pair.kind === "stock",
    };
}

function marketMatchesPair(
    market: MarketSnapshot,
    match: LivePairMatch,
    coinById: ReadonlyMap<number, CryptocurrencySnapshot>,
): boolean {
    const ticker = upper(match.pair.exchangeSymbol);
    const coin = coinById.get(market.cryptocurrencyCmcId);

    if (upper(market.exchangeSymbol) === ticker) return true;

    if (coin && upper(coin.symbol) === ticker) return true;

    if (
        match.cmc !== undefined &&
        market.cryptocurrencyCmcId === match.cmc.id
    ) {
        return true;
    }

    return false;
}

/** Verify one snapshot venue's markets against its exchange API. */
type VenueVerification = {
    kept: MarketSnapshot[];
    added: MarketSnapshot[];
    addedCoins: CryptocurrencySnapshot[];
    unlisted: SnapshotUnlistedPair[];
    gone: MarketSnapshot[];
};

function verifyVenueMarkets(
    slug: string,
    target: LiveExchangeTarget,
    exchange: ExchangeSnapshot | undefined,
    livePairs: readonly LivePairMatch[],
    snapshotMarkets: readonly MarketSnapshot[],
    coinById: ReadonlyMap<number, CryptocurrencySnapshot>,
): VenueVerification {
    const kept: MarketSnapshot[] = [];
    const added: MarketSnapshot[] = [];
    const addedCoins: CryptocurrencySnapshot[] = [];
    const gone: MarketSnapshot[] = [];
    const unlisted: SnapshotUnlistedPair[] = [];
    const matchedPairs = new Set<LivePairMatch>();

    for (const market of snapshotMarkets) {
        if (slugKey(market.exchangeSlug) !== slug) continue;

        const coin = coinById.get(market.cryptocurrencyCmcId);

        // Tokenized stocks/ETFs are not coins: drop them so the import delists
        // any old assignment.
        if (isTokenizedStock(coin?.name, coin?.slug)) {
            gone.push(market);
            continue;
        }

        const found = livePairs.find((match) =>
            marketMatchesPair(market, match, coinById),
        );

        if (found) {
            matchedPairs.add(found);
            // Keep the snapshot row but follow the exchange's live trade state.
            kept.push({ ...market, tradeEnabled: found.pair.tradeEnabled });
        } else {
            gone.push(market);
        }
    }

    for (const match of livePairs) {
        if (matchedPairs.has(match)) continue;

        if (match.pair.kind !== "token") continue;

        const ticker = upper(match.pair.exchangeSymbol);

        const known = snapshotMarkets.some((market) => {
            if (slugKey(market.exchangeSlug) !== slug) return false;

            const coin = coinById.get(market.cryptocurrencyCmcId);

            return (
                upper(market.exchangeSymbol) === ticker ||
                upper(coin?.symbol) === ticker
            );
        });

        if (known) continue;

        if (match.cmc !== undefined && match.pair.tradeEnabled && exchange) {
            added.push({
                exchangeCmcId: exchange.cmcId,
                exchangeSlug: slug,
                cryptocurrencyCmcId: match.cmc.id,
                exchangeSymbol: ticker,
                quoteCurrencyId: match.pair.quoteCurrencyId,
                tradeEnabled: true,
            });

            if (!coinById.has(match.cmc.id)) {
                addedCoins.push({
                    cmcId: match.cmc.id,
                    name: match.cmc.name,
                    symbol: match.cmc.symbol,
                    slug: match.cmc.slug,
                    logo: coinLogoUrl(match.cmc.id),
                });
            }

            continue;
        }

        if (match.cmc !== undefined || !match.pair.tradeEnabled) continue;

        const item: SnapshotUnlistedPair = {
            exchangeSlug: slug,
            ticker,
            kind: match.pair.kind,
            quoteCurrencyId: target.quoteCurrencyId,
            cmcStatus: match.cmcCandidates > 1 ? "ambiguous" : "not-on-cmc",
            cmcCandidates: match.cmcCandidates,
        };

        if (match.pair.name) item.name = match.pair.name;

        unlisted.push(item);
    }

    return { kept, added, addedCoins, unlisted, gone };
}

/**
 * Verify a snapshot against each exchange's own API. Markets CMC still lists
 * but the exchange no longer has are dropped from the snapshot (so the import
 * delist path runs). Live tokens CMC does not know yet are recorded in
 * `snapshot.live.unlisted` for manual research. A venue whose live check fails
 * keeps its CMC rows untouched.
 */
export async function verifySnapshotLive(
    snapshot: Snapshot,
    coinMap: readonly CoinMapEntry[],
    targets: readonly LiveExchangeTarget[] = LIVE_EXCHANGE_TARGETS,
): Promise<Snapshot> {
    const coinsBySymbol = buildCoinsBySymbol(coinMap);

    const coinById = new Map(
        snapshot.cryptocurrencies.map((coin) => [coin.cmcId, coin]),
    );

    const cryptocurrencies = [...snapshot.cryptocurrencies];

    const exchangeBySlug = new Map(
        snapshot.exchanges.map((exchange) => [exchange.slug, exchange]),
    );

    const targetBySlug = new Map(
        targets.map((target) => [target.slug, target]),
    );

    const liveExchanges: SnapshotLiveExchange[] = [];
    const unlisted: SnapshotUnlistedPair[] = [];
    const missing: MarketSnapshot[] = [];
    const markets: MarketSnapshot[] = [];

    for (const [slug, target] of targetBySlug) {
        const snapshotMarkets = snapshot.markets.filter(
            (market) => slugKey(market.exchangeSlug) === slug,
        );

        if (snapshotMarkets.length === 0) continue;

        let rawPairs: LiveExchangePair[];

        try {
            rawPairs = await fetchLiveExchangePairs(
                slug,
                target.quoteCurrencyId,
            );
        } catch (cause) {
            const message =
                cause instanceof Error ? cause.message : String(cause);

            console.warn(`  ${slug}: live check failed (${message})`);

            liveExchanges.push({
                slug,
                quoteCurrencyId: target.quoteCurrencyId,
                status: "error",
                livePairs: 0,
                message,
            });

            markets.push(...snapshotMarkets);
            continue;
        }

        const livePairs: LivePairMatch[] = rawPairs.map((pair) => {
            const resolved = resolvePairCmc(pair, coinsBySymbol);

            const match: LivePairMatch = {
                pair: resolved.stock ? { ...pair, kind: "stock" } : pair,
                ...resolved,
            };

            return match;
        });

        const result = verifyVenueMarkets(
            slug,
            target,
            exchangeBySlug.get(slug),
            livePairs,
            snapshotMarkets,
            coinById,
        );

        for (const coin of result.addedCoins) {
            if (coinById.has(coin.cmcId)) continue;

            coinById.set(coin.cmcId, coin);
            cryptocurrencies.push(coin);
        }

        const goneLabel = result.gone
            .slice(0, 20)
            .map((market) => market.exchangeSymbol)
            .join(", ");

        console.log(
            `  ${slug}: ${snapshotMarkets.length} CMC -> ` +
                `${result.kept.length} live` +
                (result.added.length > 0
                    ? `, +${result.added.length} new on CMC`
                    : "") +
                (result.gone.length > 0
                    ? `, ${result.gone.length} gone (${goneLabel}${result.gone.length > 20 ? "…" : ""})`
                    : "") +
                (result.unlisted.length > 0
                    ? `, ${result.unlisted.length} not on CMC`
                    : ""),
        );

        markets.push(...result.kept, ...result.added);
        missing.push(...result.gone);
        unlisted.push(...result.unlisted);

        liveExchanges.push({
            slug,
            quoteCurrencyId: target.quoteCurrencyId,
            status: "ok",
            livePairs: livePairs.length,
        });
    }

    // Any snapshot venue without a live target (e.g. a CMC-only venue) is kept.
    const verifiedSlugs = new Set(targetBySlug.keys());

    for (const market of snapshot.markets) {
        if (!verifiedSlugs.has(slugKey(market.exchangeSlug))) {
            markets.push(market);
        }
    }

    const live: SnapshotLive = {
        scannedAt: new Date().toISOString(),
        exchanges: liveExchanges,
        missing,
        unlisted,
    };

    return {
        ...snapshot,
        cryptocurrencies,
        markets,
        live,
    };
}

/** Print the live verification result stored on an imported snapshot. */
export function printSnapshotLive(live: SnapshotLive): void {
    const ok = live.exchanges.filter((item) => item.status === "ok").length;

    console.log(
        `live check: ${ok}/${live.exchanges.length} venues verified, ` +
            `${live.missing.length} markets gone from exchanges, ` +
            `${live.unlisted.length} live pairs not on CMC`,
    );

    for (const exchange of live.exchanges) {
        if (exchange.status !== "ok") {
            console.log(
                `  ${exchange.slug}: not verified (${exchange.message ?? "error"})`,
            );
        }
    }

    for (const item of live.unlisted) {
        const name = item.name ? ` (${item.name})` : "";

        const status =
            item.cmcStatus === "ambiguous"
                ? `ambiguous ticker (${item.cmcCandidates} CMC coins)`
                : "not on CMC";

        console.log(`  ${item.exchangeSlug} ${item.ticker}${name} — ${status}`);
    }
}
