import { coinLogoUrl } from "./cmc";
import {
    type Resolution,
    type ResolutionConflict,
    type ResolutionSource,
    type ResolvedCoin,
    resolveCoins,
} from "./coin-resolution";
import {
    MOBEE_COIN_STATS_URL,
    MOBEE_MARKET_SUMMARY_URL,
    MOBEE_TARGET,
    QuoteCurrency,
} from "./config";
import type { CoinMapEntry } from "./metadata";
import type {
    CryptocurrencySnapshot,
    ExchangeSnapshot,
    MarketSnapshot,
    Snapshot,
} from "./types";

/**
 * Mobee (mobee.com) is an Indonesian exchange that is not registered on
 * CoinMarketCap and publishes no documented public API. The spot-trade web app
 * reads two keyless endpoints:
 *
 * - `v1/market/summary`: every coin with its quote pairs, grouped by tag.
 *   The `All` tag is the full universe; only coins with an `IDR` pair are kept.
 * - `v1/modulus/utils/coin-stats`: per-coin metadata keyed by lower-case
 *   ticker. `data_source: "CoinMarketCap"` rows carry the CMC `slug`, which
 *   resolves to a real CMC id through the keyless coin map.
 *
 * Coins without a usable CMC slug (`Internal`/`CoinGecko` sources, or a slug
 * the active coin map does not know) fall back to Pintu-style ticker
 * resolution against lister: alias, then a single lister coin with the same
 * ticker, then a stable synthetic id.
 *
 * Tokenized stocks (xStocks / Ondo: `NVDAX`, `AAPLX`, ...) are kept: they are
 * CMC-listed tokens with real ids, and other IDR venues list them too.
 */

/** The subset of a `market/summary` coin this collector consumes. */
export type MobeeSummaryCoin = {
    exchange_ticker: string;
    coin_name?: string;
    market_summary?: Array<{ pair_ticker: string }>;
};

type MobeeSummaryResponse = {
    is_success?: boolean;
    data?: Array<{ tag_name: string; coins?: MobeeSummaryCoin[] }>;
};

/** The subset of a `coin-stats` row this collector consumes. */
export type MobeeCoinStats = {
    exchange_ticker?: string;
    data_source?: string;
    coin_name?: string;
    symbol?: string;
    slug?: string;
    image?: string;
};

type MobeeCoinStatsResponse = {
    is_success?: boolean;
    data?: Record<string, MobeeCoinStats>;
};

/** A Mobee IDR coin, normalized for resolution. */
export type MobeeCoin = {
    /** Mobee's ticker (`exchange_ticker`); the websocket topic uses it. */
    symbol: string;
    name: string;
    logo: string;
    /** CMC slug when Mobee sources the coin from CoinMarketCap. */
    cmcSlug?: string;
    /** Mobee's metadata source, for the report (`CoinMarketCap`, `Internal`...). */
    dataSource: string;
};

export type MobeeSkippedCoin = { symbol: string; reason: string };

export type NormalizedMobeeCoins = {
    coins: MobeeCoin[];
    skipped: MobeeSkippedCoin[];
};

/** A lister coin as returned by `GET /cryptocurrency?limit=-1`. */
export type MobeeDbCoin = {
    cmcId: number;
    symbol: string;
    name: string;
    slug: string;
};

export type MobeeResolutionSource = ResolutionSource;

export type MobeeResolvedCoin = ResolvedCoin<
    MobeeCoin,
    MobeeDbCoin,
    CoinMapEntry
>;

export type MobeeConflict = ResolutionConflict<MobeeDbCoin>;

export type MobeeResolution = Resolution<MobeeCoin, MobeeDbCoin, CoinMapEntry>;

export type MobeeReport = {
    scannedAt: string;
    exchange: { name: string; slug: string; cmcId: number };
    totals: {
        idrCoins: number;
        resolved: number;
        fromCmc: number;
        fromDb: number;
        fromAlias: number;
        synthetic: number;
        conflicts: number;
        skipped: number;
    };
    resolved: Array<{
        symbol: string;
        name: string;
        cmcId: number;
        source: MobeeResolutionSource;
        dataSource: string;
    }>;
    conflicts: MobeeConflict[];
    skipped: MobeeSkippedCoin[];
};

/**
 * Manual disambiguations for tickers without a CMC slug that several lister
 * coins share. Empty for now: review `data/mobee-symbols.json` after a scan and
 * add an entry when a conflict appears instead of letting the resolver guess.
 */
export const MOBEE_SYMBOL_ALIASES: ReadonlyMap<string, number> = new Map();

/**
 * Mobee tickers that are a *different* coin from the lister coin sharing the
 * ticker. They skip the ticker match and always get their own synthetic id.
 * Names cannot decide this automatically (`EIGEN` is "EigenLayer" on Mobee and
 * "EigenCloud" in lister, yet the same coin), so the list is manual:
 *
 * - `MGO`: Mobee lists MetaGO (metagocoin.com, ~3 IDR), not Mango Network
 *   (CMC 36935, ~115 IDR), which Bitget trades as MGO.
 *
 * Review `data/mobee-symbols.json` ticker matches (`source: "db"`) after a scan.
 */
export const MOBEE_DISTINCT_SYMBOLS: ReadonlySet<string> = new Set(["MGO"]);

function upper(value: string | undefined): string {
    return (value ?? "").trim().toUpperCase();
}

async function fetchMobeeJson<T>(url: string, label: string): Promise<T> {
    const response = await fetch(url, {
        headers: { accept: "application/json" },
    });

    if (!response.ok) {
        throw new Error(`${label} failed: HTTP ${response.status}`);
    }

    // SAFETY: the raw response types are all-optional and every field is read
    // defensively; a body of another shape throws while it is normalized,
    // which fails this scan before anything is imported.
    return (await response.json()) as T;
}

/** Fetch the `All` tag of the market summary (every listed coin). */
export async function fetchMobeeSummary(): Promise<MobeeSummaryCoin[]> {
    const body = await fetchMobeeJson<MobeeSummaryResponse>(
        MOBEE_MARKET_SUMMARY_URL,
        "mobee market summary",
    );

    const all = body.data?.find((tag) => tag.tag_name === "All")?.coins;

    if (!Array.isArray(all)) {
        throw new Error("mobee market summary: expected an `All` tag");
    }

    return all;
}

/** Fetch per-coin metadata keyed by lower-case ticker. */
export async function fetchMobeeCoinStats(): Promise<
    Record<string, MobeeCoinStats>
> {
    const body = await fetchMobeeJson<MobeeCoinStatsResponse>(
        MOBEE_COIN_STATS_URL,
        "mobee coin stats",
    );

    if (!(body.data instanceof Object)) {
        throw new Error("mobee coin stats: expected a data object");
    }

    return body.data;
}

/**
 * One row per Mobee coin that has an IDR pair. USDT/USDC-only coins are
 * skipped (and reported): lister models Mobee as an IDR venue.
 */
export function normalizeMobeeCoins(
    summary: readonly MobeeSummaryCoin[],
    stats: Readonly<Record<string, MobeeCoinStats>>,
): NormalizedMobeeCoins {
    const coins = new Map<string, MobeeCoin>();
    const skipped: MobeeSkippedCoin[] = [];

    for (const item of summary) {
        const symbol = upper(item.exchange_ticker);

        if (!symbol) {
            skipped.push({ symbol: "?", reason: "missing ticker" });
            continue;
        }

        const quotes = (item.market_summary ?? []).map((pair) =>
            upper(pair.pair_ticker),
        );

        if (!quotes.includes("IDR")) {
            skipped.push({
                symbol,
                reason: `no IDR pair (${quotes.join("/") || "none"})`,
            });
            continue;
        }

        if (coins.has(symbol)) {
            skipped.push({ symbol, reason: "duplicate ticker" });
            continue;
        }

        const stat = stats[symbol.toLowerCase()];
        const dataSource = stat?.data_source?.trim() || "unknown";
        const slug = stat?.slug?.trim().toLowerCase();

        coins.set(symbol, {
            symbol,
            name: item.coin_name?.trim() || stat?.coin_name?.trim() || symbol,
            logo: stat?.image?.trim() || "",
            dataSource,
            cmcSlug: dataSource === "CoinMarketCap" && slug ? slug : undefined,
        });
    }

    return {
        coins: [...coins.values()].sort((a, b) =>
            a.symbol.localeCompare(b.symbol),
        ),
        skipped,
    };
}

/**
 * Resolve Mobee coins to CMC ids through the shared non-CMC ladder: CMC slug,
 * manual alias, unique lister ticker, synthetic id (`coin-resolution.ts`).
 */
export function resolveMobeeCoins(
    coins: readonly MobeeCoin[],
    coinMapBySlug: ReadonlyMap<string, CoinMapEntry>,
    dbCoins: readonly MobeeDbCoin[],
    aliases: ReadonlyMap<string, number> = MOBEE_SYMBOL_ALIASES,
    distinct: ReadonlySet<string> = MOBEE_DISTINCT_SYMBOLS,
): MobeeResolution {
    return resolveCoins({
        coins,
        coinMapBySlug,
        dbCoins,
        aliases,
        distinct,
    });
}

/** Build the lister snapshot for the resolved Mobee markets. */
export function buildMobeeSnapshot(resolution: MobeeResolution): Snapshot {
    const exchange: ExchangeSnapshot = {
        cmcId: MOBEE_TARGET.exchangeCmcId,
        name: MOBEE_TARGET.name,
        slug: MOBEE_TARGET.slug,
        logo: MOBEE_TARGET.logo,
        baseCurrency: MOBEE_TARGET.baseCurrency,
        registeredOnCmc: false,
    };

    const markets: MarketSnapshot[] = [];
    const cryptocurrencies: CryptocurrencySnapshot[] = [];

    for (const item of resolution.resolved) {
        markets.push({
            exchangeCmcId: exchange.cmcId,
            exchangeSlug: exchange.slug,
            cryptocurrencyCmcId: item.cmcId,
            // Mobee's own ticker (`NVDAX` even where CMC says `NVDAON`): the
            // sender subscribes `order_book.<exchangeSymbol>_IDR.current`.
            exchangeSymbol: item.coin.symbol,
            quoteCurrencyId: QuoteCurrency.IDR,
            // The summary only lists tradable pairs; there is no halt flag.
            tradeEnabled: true,
        });

        // Existing lister rows keep their canonical metadata.
        if (item.dbCoin) continue;
        cryptocurrencies.push(
            item.cmc
                ? {
                      cmcId: item.cmcId,
                      name: item.cmc.name,
                      symbol: item.cmc.symbol,
                      slug: item.cmc.slug,
                      logo: coinLogoUrl(item.cmcId),
                  }
                : {
                      cmcId: item.cmcId,
                      name: item.coin.name,
                      symbol: item.coin.symbol,
                      slug: item.coin.symbol.toLowerCase(),
                      logo: item.coin.logo,
                  },
        );
    }

    return {
        scrapedAt: new Date().toISOString(),
        source: "mobee-public",
        exchanges: [exchange],
        cryptocurrencies,
        markets,
    };
}

export function buildMobeeReport(
    normalized: NormalizedMobeeCoins,
    resolution: MobeeResolution,
    scannedAt: Date = new Date(),
): MobeeReport {
    const count = (source: MobeeResolutionSource) =>
        resolution.resolved.filter((item) => item.source === source).length;

    return {
        scannedAt: scannedAt.toISOString(),
        exchange: {
            name: MOBEE_TARGET.name,
            slug: MOBEE_TARGET.slug,
            cmcId: MOBEE_TARGET.exchangeCmcId,
        },
        totals: {
            idrCoins: normalized.coins.length,
            resolved: resolution.resolved.length,
            fromCmc: count("cmc"),
            fromDb: count("db"),
            fromAlias: count("alias"),
            synthetic: count("synthetic"),
            conflicts: resolution.conflicts.length,
            skipped: normalized.skipped.length,
        },
        resolved: resolution.resolved.map((item) => ({
            symbol: item.coin.symbol,
            name: item.coin.name,
            cmcId: item.cmcId,
            source: item.source,
            dataSource: item.coin.dataSource,
        })),
        conflicts: resolution.conflicts,
        skipped: normalized.skipped,
    };
}

export function renderMobeeReport(report: MobeeReport): string {
    const { totals } = report;

    const lines = [
        `mobee: ${totals.idrCoins} IDR coins`,
        `  resolved: ${totals.resolved} (cmc slug ${totals.fromCmc}, ` +
            `db ${totals.fromDb}, alias ${totals.fromAlias}, ` +
            `synthetic ${totals.synthetic})`,
        `  skipped:  ${totals.skipped} (no IDR pair)`,
    ];

    const fallbacks = report.resolved.filter((item) => item.source !== "cmc");

    if (fallbacks.length > 0) {
        lines.push(
            `  ticker-resolved: ${fallbacks
                .map((item) => `${item.symbol}->${item.cmcId} (${item.source})`)
                .join(", ")}`,
        );
    }

    if (report.conflicts.length > 0) {
        lines.push("  conflicts (skipped, resolve manually):");

        for (const conflict of report.conflicts) {
            const candidates = conflict.candidates
                .map((coin) => `${coin.cmcId} ${coin.name} (${coin.slug})`)
                .join(" | ");

            lines.push(
                `    ${conflict.symbol}: ${candidates || "id already taken"}`,
            );
        }
    }

    return `${lines.join("\n")}\n`;
}
