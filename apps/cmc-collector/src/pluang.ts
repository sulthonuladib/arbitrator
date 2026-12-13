import { coinLogoUrl } from "./cmc";
import {
    type Resolution,
    type ResolutionConflict,
    type ResolutionSource,
    type ResolvedCoin,
    resolveCoins,
} from "./coin-resolution";
import { PLUANG_CRYPTO_INFO_URL, PLUANG_TARGET, QuoteCurrency } from "./config";
import type { CoinMapEntry } from "./metadata";
import type {
    CryptocurrencySnapshot,
    ExchangeSnapshot,
    MarketSnapshot,
    Snapshot,
} from "./types";

/**
 * Pluang (`trade.pluang.com`) is not registered on CoinMarketCap and publishes
 * no documented public API. The web terminal reads two keyless endpoints on
 * `api-pluang.pluang.com`:
 *
 * - `cryptoCurrencyInfo` is the whole IDR universe in one request: every coin
 *   with its own ticker (`symbol`), display name, icon, `enableProMode` flag
 *   and — the useful part — `exchangeSymbols.coinmarket`, a CMC slug. Pluang
 *   quotes everything against IDR (`shortName` is `<TICKER>-IDR`).
 * - `trading-info?cryptocurrency=<TICKER>` is per coin: the orderbook channel
 *   (`one_second:crypto:order_book:<id>_<granularity>`), the price step
 *   (granularity), and the flags the web app uses to hide the book.
 *
 * Only coins with `enableProMode: true` get a live order book: subscribing to
 * the channel of a non-pro coin (USDT-IDR among them) yields no frames at all.
 * Those markets are still real, so they are imported — the sender worker skips
 * the ones without a book.
 */

/** The subset of a `cryptoCurrencyInfo` row this collector consumes. */
export type PluangCoinRaw = {
    id: number;
    symbol: string;
    name?: string;
    shortName?: string;
    icon?: string;
    currencyCode?: string;
    enableProMode?: boolean;
    /** Per-venue tickers plus `coinmarket`, which is the CMC slug. */
    exchangeSymbols?: Record<string, string | undefined>;
};

type PluangCryptoInfoResponse = {
    statusCode?: number;
    data?: PluangCoinRaw[];
};

/** A Pluang IDR market, normalized for resolution. */
export type PluangCoin = {
    /** Pluang's own ticker; what lister stores as `market.exchangeSymbol`. */
    symbol: string;
    name: string;
    logo: string;
    /** Pluang's internal crypto id (`one_second:crypto:order_book:<id>_...`). */
    pluangId: number;
    /** CMC slug from `exchangeSymbols.coinmarket`, when the row carries one. */
    cmcSlug?: string;
    /** False for the coins whose order book Pluang hides (no frames). */
    hasOrderBook: boolean;
};

export type PluangSkippedCoin = { symbol: string; reason: string };

export type NormalizedPluangCoins = {
    coins: PluangCoin[];
    skipped: PluangSkippedCoin[];
};

/** A lister coin as returned by `GET /cryptocurrency?limit=-1`. */
export type PluangDbCoin = {
    cmcId: number;
    symbol: string;
    name: string;
    slug: string;
};

export type PluangResolutionSource = ResolutionSource;

export type PluangResolvedCoin = ResolvedCoin<
    PluangCoin,
    PluangDbCoin,
    CoinMapEntry
>;

export type PluangConflict = ResolutionConflict<PluangDbCoin>;

export type PluangResolution = Resolution<
    PluangCoin,
    PluangDbCoin,
    CoinMapEntry
>;

export type PluangReport = {
    scannedAt: string;
    exchange: { name: string; slug: string; cmcId: number };
    totals: {
        idrCoins: number;
        withOrderBook: number;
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
        source: PluangResolutionSource;
        hasOrderBook: boolean;
    }>;
    conflicts: PluangConflict[];
    skipped: PluangSkippedCoin[];
};

/**
 * Manual disambiguations for tickers the CMC slug cannot settle. Pluang leaves
 * `exchangeSymbols.coinmarket` empty for a handful of coins; these two would
 * otherwise be a conflict against lister's many same-ticker coins. Both are the
 * CMC coin whose name is identical to Pluang's:
 *
 * - `PEPE` -> Pepe (24478), not one of the 14 other "pepe" tokens;
 * - `VELO` -> Velo (7127), not Velodrome Finance.
 *
 * Review `data/pluang-symbols.json` after a scan; add here instead of letting
 * the resolver guess.
 */
export const PLUANG_SYMBOL_ALIASES: ReadonlyMap<string, number> = new Map([
    ["PEPE", 24478],
    ["VELO", 7127],
]);

function upper(value: string | undefined): string {
    return (value ?? "").trim().toUpperCase();
}

async function fetchPluangJson<T>(url: string, label: string): Promise<T> {
    const response = await fetch(url, {
        headers: {
            accept: "application/json, text/plain, */*",
            // The API rejects a bare request: it wants the web terminal's
            // origin. No key, cookie or token is involved.
            origin: "https://trade.pluang.com",
            referer: "https://trade.pluang.com/trade/USDT-IDR",
            "x-platform": "desktop-web",
        },
    });

    if (!response.ok) {
        throw new Error(`${label} failed: HTTP ${response.status}`);
    }

    // SAFETY: the raw response types are all-optional and every field is read
    // defensively; a body of another shape throws while it is normalized,
    // which fails this scan before anything is imported.
    return (await response.json()) as T;
}

/** Fetch the full IDR crypto catalogue (one request). */
export async function fetchPluangCoins(): Promise<PluangCoinRaw[]> {
    const body = await fetchPluangJson<PluangCryptoInfoResponse>(
        PLUANG_CRYPTO_INFO_URL,
        "pluang crypto info",
    );

    if (body.statusCode !== undefined && body.statusCode !== 200) {
        throw new Error(`pluang crypto info: status ${body.statusCode}`);
    }

    const coins = body.data;

    if (!Array.isArray(coins)) {
        throw new Error("pluang crypto info: expected a data array");
    }

    return coins;
}

/**
 * The per-coin `trading-info` endpoint (orderbook channel + price step) is the
 * sender worker's business, not the scan's: it is one request per coin, and the
 * catalogue already says which coins have a book (`enableProMode`).
 */

/**
 * One row per Pluang IDR market. A row whose quote is not IDR is skipped: the
 * exchange is classified `baseCurrency: "idr"` and the sender prices IDR books.
 */
export function normalizePluangCoins(
    raw: readonly PluangCoinRaw[],
): NormalizedPluangCoins {
    const coins = new Map<string, PluangCoin>();
    const skipped: PluangSkippedCoin[] = [];

    for (const item of raw) {
        const symbol = upper(item.symbol);

        if (!symbol) {
            skipped.push({ symbol: "?", reason: "missing ticker" });
            continue;
        }

        const quote = upper(item.currencyCode);
        const shortName = upper(item.shortName);

        if (quote !== "IDR" && !shortName.endsWith("-IDR")) {
            skipped.push({
                symbol,
                reason: `quote ${quote || shortName || "?"}`,
            });
            continue;
        }

        if (!Number.isFinite(item.id)) {
            skipped.push({ symbol, reason: "missing Pluang crypto id" });
            continue;
        }

        if (coins.has(symbol)) {
            skipped.push({ symbol, reason: "duplicate ticker" });
            continue;
        }

        const slug = item.exchangeSymbols?.coinmarket?.trim().toLowerCase();
        coins.set(symbol, {
            symbol,
            name: item.name?.trim() || symbol,
            logo: item.icon?.trim() || "",
            pluangId: item.id,
            hasOrderBook: item.enableProMode === true,
            cmcSlug: slug || undefined,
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
 * Resolve Pluang coins to CMC ids through the shared non-CMC ladder: CMC slug,
 * manual alias, unique lister ticker, synthetic id (`coin-resolution.ts`).
 */
export function resolvePluangCoins(
    coins: readonly PluangCoin[],
    coinMapBySlug: ReadonlyMap<string, CoinMapEntry>,
    dbCoins: readonly PluangDbCoin[],
    aliases: ReadonlyMap<string, number> = PLUANG_SYMBOL_ALIASES,
): PluangResolution {
    return resolveCoins({ coins, coinMapBySlug, dbCoins, aliases });
}

/** Build the lister snapshot for the resolved Pluang markets. */
export function buildPluangSnapshot(resolution: PluangResolution): Snapshot {
    const exchange: ExchangeSnapshot = {
        cmcId: PLUANG_TARGET.exchangeCmcId,
        name: PLUANG_TARGET.name,
        slug: PLUANG_TARGET.slug,
        logo: PLUANG_TARGET.logo,
        baseCurrency: PLUANG_TARGET.baseCurrency,
        registeredOnCmc: false,
    };

    const markets: MarketSnapshot[] = [];
    const cryptocurrencies: CryptocurrencySnapshot[] = [];

    for (const item of resolution.resolved) {
        markets.push({
            exchangeCmcId: exchange.cmcId,
            exchangeSlug: exchange.slug,
            cryptocurrencyCmcId: item.cmcId,
            // Pluang's own ticker: the worker resolves its orderbook channel
            // through `trading-info?cryptocurrency=<ticker>`.
            exchangeSymbol: item.coin.symbol,
            quoteCurrencyId: QuoteCurrency.IDR,
            // The catalogue has no halt flag; a halted book simply goes quiet.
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
        source: "pluang-public",
        exchanges: [exchange],
        cryptocurrencies,
        markets,
    };
}

export function buildPluangReport(
    normalized: NormalizedPluangCoins,
    resolution: PluangResolution,
    scannedAt: Date = new Date(),
): PluangReport {
    const count = (source: PluangResolutionSource) =>
        resolution.resolved.filter((item) => item.source === source).length;

    return {
        scannedAt: scannedAt.toISOString(),
        exchange: {
            name: PLUANG_TARGET.name,
            slug: PLUANG_TARGET.slug,
            cmcId: PLUANG_TARGET.exchangeCmcId,
        },
        totals: {
            idrCoins: normalized.coins.length,
            withOrderBook: normalized.coins.filter((coin) => coin.hasOrderBook)
                .length,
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
            hasOrderBook: item.coin.hasOrderBook,
        })),
        conflicts: resolution.conflicts,
        skipped: normalized.skipped,
    };
}

export function renderPluangReport(report: PluangReport): string {
    const { totals } = report;

    const lines = [
        `pluang: ${totals.idrCoins} IDR markets ` +
            `(${totals.withOrderBook} with a live order book)`,
        `  resolved: ${totals.resolved} (cmc slug ${totals.fromCmc}, ` +
            `db ${totals.fromDb}, alias ${totals.fromAlias}, ` +
            `synthetic ${totals.synthetic})`,
        `  skipped:  ${totals.skipped} (non-IDR rows)`,
    ];

    const fallbacks = report.resolved.filter((item) => item.source !== "cmc");

    if (fallbacks.length > 0) {
        lines.push(
            `  ticker-resolved: ${fallbacks
                .map((item) => `${item.symbol}->${item.cmcId} (${item.source})`)
                .join(", ")}`,
        );
    }

    const noBook = report.resolved.filter((item) => !item.hasOrderBook);

    if (noBook.length > 0) {
        lines.push(
            `  no order book: ${noBook.length} markets ` +
                `(the sender skips them, e.g. ${noBook
                    .slice(0, 5)
                    .map((item) => item.symbol)
                    .join(", ")})`,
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
