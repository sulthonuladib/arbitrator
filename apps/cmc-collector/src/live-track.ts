import { mkdir } from "node:fs/promises";
import { join } from "node:path";

import {
    fetchLiveExchangePairs,
    LIVE_EXCHANGE_TARGETS,
    type LiveExchangePair,
    type LiveExchangeTarget,
    type LivePairKind,
} from "./exchange-api";
import type { CoinMapEntry } from "./metadata";
import { isTokenizedStock } from "./tokenized-stock";
import type { SnapshotUnlistedPair } from "./types";

export const LIVE_SCAN_FILE = "live-scan.json";
export const NEW_LISTINGS_FILE = "new-listings.json";

/** How a live ticker maps to CoinMarketCap. */
export type LiveCmcStatus = "on-cmc" | "ambiguous" | "not-on-cmc";

/** A live pair plus the CMC identity resolved from the coin map. */
export type ResolvedLivePair = LiveExchangePair & {
    /** Active CMC coin when exactly one matches the ticker. */
    cmc?: CoinMapEntry;
    /** Active CMC coins sharing the ticker: 0 = none, 1 = unique, >1 = ambiguous. */
    cmcCandidates: number;
    cmcStatus: LiveCmcStatus;
};

export type LiveExchangeScan = {
    slug: string;
    quoteCurrencyId: number;
    scannedAt: string;
    status: "ok" | "error";
    message?: string;
    pairs: ResolvedLivePair[];
};

export type LiveScanSnapshot = {
    scannedAt: string;
    exchanges: LiveExchangeScan[];
};

/** One new listing discovered from an exchange's own API and tracked across scans. */
export type TrackedListing = {
    exchangeSlug: string;
    ticker: string;
    name?: string;
    kind: LivePairKind;
    quoteCurrencyId: number;
    firstSeenAt: string;
    lastSeenAt: string;
    cmcStatus: LiveCmcStatus;
    cmcId?: number;
    cmcName?: string;
    cmcSymbol?: string;
    cmcSlug?: string;
    cmcCandidates: number;
    /** True once a lister market exists for this exchange + ticker. */
    assigned: boolean;
    assignedAt?: string;
    marketId?: number;
};

export type NewListingsTracker = {
    updatedAt: string;
    entries: TrackedListing[];
};

export type ListerMarketRow = {
    id: number;
    exchangeId: number;
    cryptocurrencyId: number;
    exchangeSymbol: string;
    tradeEnabled: boolean;
};

export type ListerCoinRow = {
    id: number;
    cmcId: number;
    symbol: string;
    name: string;
    slug: string;
};

export type ListerIndex = {
    exchangeIdBySlug: ReadonlyMap<string, number>;
    markets: readonly ListerMarketRow[];
    coins: readonly ListerCoinRow[];
};

export type MissingLiveMarket = {
    market: ListerMarketRow;
    coin?: ListerCoinRow;
};

export type LiveExchangeDiff = {
    slug: string;
    livePairs: number;
    tokenPairs: number;
    missing: MissingLiveMarket[];
    newListings: ResolvedLivePair[];
};

export type LiveListerDiff = {
    exchanges: LiveExchangeDiff[];
    newListings: ResolvedLivePair[];
    missing: MissingLiveMarket[];
};

export type TrackerUpdate = {
    tracker: NewListingsTracker;
    pending: TrackedListing[];
    assignedNow: TrackedListing[];
};

function upper(value: string | undefined): string {
    return (value ?? "").trim().toUpperCase();
}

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

/** Attach the CMC identity (or its absence) to every live pair. */
export function resolveLivePairs(
    pairs: readonly LiveExchangePair[],
    coinMap: readonly CoinMapEntry[],
): ResolvedLivePair[] {
    const bySymbol = buildCoinsBySymbol(coinMap);

    const resolved: ResolvedLivePair[] = [];

    for (const pair of pairs) {
        const candidates = bySymbol.get(upper(pair.exchangeSymbol)) ?? [];

        const stockByName =
            pair.kind === "stock" || isTokenizedStock(pair.name);

        if (candidates.length === 1) {
            const cmc = candidates[0];
            const stock = stockByName || isTokenizedStock(cmc?.name, cmc?.slug);

            resolved.push({
                ...pair,
                cmc,
                cmcCandidates: 1,
                cmcStatus: "on-cmc",
                kind: stock ? "stock" : pair.kind,
            });
            continue;
        }

        resolved.push({
            ...pair,
            cmcCandidates: candidates.length,
            cmcStatus: candidates.length > 1 ? "ambiguous" : "not-on-cmc",
            kind: stockByName ? "stock" : pair.kind,
        });
    }

    return resolved;
}

/** Scan every live venue's own public API; a failing venue is recorded, not fatal. */
export async function scanLiveExchanges(
    coinMap: readonly CoinMapEntry[],
    targets: readonly LiveExchangeTarget[] = LIVE_EXCHANGE_TARGETS,
): Promise<LiveScanSnapshot> {
    const exchanges: LiveExchangeScan[] = [];

    for (const target of targets) {
        const scannedAt = new Date().toISOString();

        try {
            const raw = await fetchLiveExchangePairs(
                target.slug,
                target.quoteCurrencyId,
            );

            const pairs = resolveLivePairs(raw, coinMap);

            exchanges.push({
                slug: target.slug,
                quoteCurrencyId: target.quoteCurrencyId,
                scannedAt,
                status: "ok",
                pairs,
            });

            console.log(`  ${target.slug}: ${pairs.length} live pairs`);
        } catch (cause) {
            const message =
                cause instanceof Error ? cause.message : String(cause);

            exchanges.push({
                slug: target.slug,
                quoteCurrencyId: target.quoteCurrencyId,
                scannedAt,
                status: "error",
                message,
                pairs: [],
            });

            console.warn(`  ${target.slug}: scan failed (${message})`);
        }
    }

    return { scannedAt: new Date().toISOString(), exchanges };
}

function marketMatchesPair(
    market: ListerMarketRow,
    coin: ListerCoinRow | undefined,
    pair: ResolvedLivePair,
): boolean {
    const ticker = upper(pair.exchangeSymbol);

    if (upper(market.exchangeSymbol) === ticker) return true;

    if (coin && upper(coin.symbol) === ticker) return true;

    if (pair.cmc && coin && pair.cmc.id === coin.cmcId) return true;

    return false;
}

/** Compare each verified venue's live pairs against lister assignments. */
export function diffLiveAgainstLister(
    live: LiveScanSnapshot,
    lister: ListerIndex,
): LiveListerDiff {
    const coinById = new Map<number, ListerCoinRow>();

    for (const coin of lister.coins) coinById.set(coin.id, coin);

    const exchanges: LiveExchangeDiff[] = [];
    const allNewListings: ResolvedLivePair[] = [];
    const allMissing: MissingLiveMarket[] = [];

    for (const scan of live.exchanges) {
        if (scan.status !== "ok") continue;

        const exchangeId = lister.exchangeIdBySlug.get(scan.slug);

        const markets =
            exchangeId !== undefined
                ? lister.markets.filter((row) => row.exchangeId === exchangeId)
                : [];

        const missing: MissingLiveMarket[] = [];

        for (const market of markets) {
            const coin = coinById.get(market.cryptocurrencyId);

            const found = scan.pairs.some(
                (pair) =>
                    pair.kind !== "stock" &&
                    marketMatchesPair(market, coin, pair),
            );

            if (!found) missing.push({ market, coin });
        }

        const newListings: ResolvedLivePair[] = [];

        for (const pair of scan.pairs) {
            if (pair.kind !== "token") continue;

            if (!pair.tradeEnabled) continue;

            const matched = markets.some((market) =>
                marketMatchesPair(
                    market,
                    coinById.get(market.cryptocurrencyId),
                    pair,
                ),
            );

            if (!matched) newListings.push(pair);
        }

        const tokenPairs = scan.pairs.filter(
            (pair) => pair.kind === "token",
        ).length;

        exchanges.push({
            slug: scan.slug,
            livePairs: scan.pairs.length,
            tokenPairs,
            missing,
            newListings,
        });

        allMissing.push(...missing);
        allNewListings.push(...newListings);
    }

    return {
        exchanges,
        newListings: allNewListings,
        missing: allMissing,
    };
}

const trackerKey = (exchangeSlug: string, ticker: string): string =>
    `${exchangeSlug}:${upper(ticker)}`;

function findAssignedMarket(
    entry: TrackedListing,
    lister: ListerIndex,
): { market: ListerMarketRow; coin?: ListerCoinRow } | undefined {
    const exchangeId = lister.exchangeIdBySlug.get(entry.exchangeSlug);

    if (exchangeId === undefined) return undefined;

    const coinById = new Map<number, ListerCoinRow>();

    for (const coin of lister.coins) coinById.set(coin.id, coin);

    const ticker = upper(entry.ticker);

    for (const market of lister.markets) {
        if (market.exchangeId !== exchangeId) continue;

        const coin = coinById.get(market.cryptocurrencyId);

        if (upper(market.exchangeSymbol) === ticker) return { market, coin };

        if (coin && upper(coin.symbol) === ticker) return { market, coin };
    }

    return undefined;
}

function trackerEntryFromPair(
    slug: string,
    pair: ResolvedLivePair,
    previous: TrackedListing | undefined,
    nowIso: string,
): TrackedListing {
    const entry: TrackedListing = {
        exchangeSlug: slug,
        ticker: upper(pair.exchangeSymbol),
        kind: pair.kind,
        quoteCurrencyId: pair.quoteCurrencyId,
        firstSeenAt: previous?.firstSeenAt ?? nowIso,
        lastSeenAt: nowIso,
        cmcStatus: pair.cmcStatus,
        cmcCandidates: pair.cmcCandidates,
        assigned: false,
    };

    if (pair.name) entry.name = pair.name;

    if (pair.cmc) {
        entry.cmcId = pair.cmc.id;
        entry.cmcName = pair.cmc.name;
        entry.cmcSymbol = pair.cmc.symbol;
        entry.cmcSlug = pair.cmc.slug;
    }

    return entry;
}

/**
 * Refresh the new-listing tracker from a live diff. Entries become `assigned`
 * once a lister market matches them; entries that vanished from the exchange
 * are dropped. Returns pending (unassigned) entries and ones assigned this run.
 */
export function updateNewListingsTracker(
    previous: NewListingsTracker | undefined,
    live: LiveScanSnapshot,
    diff: LiveListerDiff,
    lister: ListerIndex,
    now: Date = new Date(),
): TrackerUpdate {
    const nowIso = now.toISOString();

    const previousByKey = new Map<string, TrackedListing>();

    for (const entry of previous?.entries ?? []) {
        previousByKey.set(trackerKey(entry.exchangeSlug, entry.ticker), entry);
    }

    const liveKeys = new Set<string>();

    for (const scan of live.exchanges) {
        if (scan.status !== "ok") continue;

        for (const pair of scan.pairs) {
            liveKeys.add(trackerKey(scan.slug, pair.exchangeSymbol));
        }
    }

    const entries = new Map<string, TrackedListing>();
    const assignedNow: TrackedListing[] = [];
    const seenNow = new Set<string>();

    for (const exchangeDiff of diff.exchanges) {
        for (const pair of exchangeDiff.newListings) {
            const key = trackerKey(exchangeDiff.slug, pair.exchangeSymbol);

            seenNow.add(key);

            entries.set(
                key,
                trackerEntryFromPair(
                    exchangeDiff.slug,
                    pair,
                    previousByKey.get(key),
                    nowIso,
                ),
            );
        }
    }

    // A previously tracked listing that is now matched by lister is assigned;
    // one no longer live on the exchange is dropped.
    for (const [key, previousEntry] of previousByKey) {
        if (seenNow.has(key)) continue;

        if (!liveKeys.has(key)) continue;

        const match = findAssignedMarket(previousEntry, lister);

        if (!match) continue;

        const entry: TrackedListing = {
            ...previousEntry,
            assigned: true,
            assignedAt: previousEntry.assignedAt ?? nowIso,
            marketId: match.market.id,
        };

        entries.set(key, entry);

        if (!previousEntry.assigned) assignedNow.push(entry);
    }

    // Keep already-assigned entries that are still live so the tracker is an
    // audit trail, and still flag them assigned.
    for (const [key, previousEntry] of previousByKey) {
        if (entries.has(key) || !previousEntry.assigned) continue;

        if (!liveKeys.has(key)) continue;

        entries.set(key, {
            ...previousEntry,
            lastSeenAt: nowIso,
        });
    }

    const sorted = [...entries.values()].sort(
        (a, b) =>
            a.exchangeSlug.localeCompare(b.exchangeSlug) ||
            a.ticker.localeCompare(b.ticker),
    );

    return {
        tracker: { updatedAt: nowIso, entries: sorted },
        pending: sorted.filter((entry) => !entry.assigned),
        assignedNow,
    };
}

function renderCmcTarget(pair: ResolvedLivePair): string {
    if (pair.cmc) {
        return `${pair.cmc.id} ${pair.cmc.name} (${pair.cmc.slug})`;
    }

    if (pair.cmcStatus === "ambiguous") {
        return `ambiguous ticker (${pair.cmcCandidates} CMC coins)`;
    }

    return "not on CMC";
}

/** Render the live scan diff and pending new listings for a terminal. */
export function renderLiveReport(
    live: LiveScanSnapshot,
    diff: LiveListerDiff,
    update: TrackerUpdate,
): string {
    const failed = live.exchanges.filter((scan) => scan.status !== "ok");

    const lines = [
        `live scan: ${live.exchanges.length} exchanges ` +
            `(${live.exchanges.length - failed.length} ok, ${failed.length} failed)`,
    ];

    for (const exchange of diff.exchanges) {
        const pending = exchange.newListings.filter(
            (pair) => pair.cmcStatus !== "on-cmc",
        ).length;

        lines.push(
            `  ${exchange.slug.padEnd(16)} live:${String(exchange.livePairs).padStart(4)} ` +
                `new:${String(exchange.newListings.length).padStart(3)} ` +
                `(unlisted:${String(pending).padStart(3)}) ` +
                `missing:${String(exchange.missing.length).padStart(3)}`,
        );
    }

    for (const scan of failed) {
        lines.push(`  ${scan.slug.padEnd(16)} FAILED: ${scan.message ?? "?"}`);
    }

    const onCmc = diff.newListings.filter(
        (pair) => pair.cmcStatus === "on-cmc",
    );

    const unlisted = diff.newListings.filter(
        (pair) => pair.cmcStatus !== "on-cmc",
    );

    if (onCmc.length > 0) {
        lines.push(`new listings on CMC (pending import): ${onCmc.length}`);

        for (const exchange of diff.exchanges) {
            for (const pair of exchange.newListings) {
                if (pair.cmcStatus !== "on-cmc") continue;

                lines.push(
                    `  ${exchange.slug} ${upper(pair.exchangeSymbol)} -> ${renderCmcTarget(pair)}`,
                );
            }
        }
    }

    if (unlisted.length > 0) {
        lines.push(
            `new listings not on CMC yet (research needed): ${unlisted.length}`,
        );

        for (const exchange of diff.exchanges) {
            for (const pair of exchange.newListings) {
                if (pair.cmcStatus === "on-cmc") continue;

                const name = pair.name ? ` (${pair.name})` : "";

                lines.push(
                    `  ${exchange.slug} ${upper(pair.exchangeSymbol)}${name} — ${renderCmcTarget(pair)}`,
                );
            }
        }
    }

    const pending = update.pending;

    if (pending.length > 0) {
        lines.push(`tracked as pending assignment: ${pending.length}`);

        for (const entry of pending) {
            lines.push(
                `  ${entry.exchangeSlug} ${entry.ticker}` +
                    (entry.cmcId !== undefined ? ` -> ${entry.cmcId}` : ""),
            );
        }
    }

    if (diff.missing.length > 0) {
        lines.push(
            `missing on exchange (live verified, will delist): ${diff.missing.length}`,
        );

        for (const exchange of diff.exchanges) {
            for (const item of exchange.missing) {
                const coin = item.coin
                    ? `${item.coin.symbol} (cmc:${item.coin.cmcId})`
                    : `coin:${item.market.cryptocurrencyId}`;

                lines.push(
                    `  ${exchange.slug} ${item.market.exchangeSymbol} — ${coin}`,
                );
            }
        }
    }

    if (update.assignedNow.length > 0) {
        lines.push(`assigned since last scan: ${update.assignedNow.length}`);

        for (const entry of update.assignedNow) {
            lines.push(
                `  ${entry.exchangeSlug} ${entry.ticker} -> market ${entry.marketId ?? "?"}`,
            );
        }
    }

    return `${lines.join("\n")}\n`;
}

async function writeJsonFile<T>(filePath: string, value: T): Promise<void> {
    await Bun.write(filePath, `${JSON.stringify(value, null, 2)}\n`);
}

async function readJsonFile<T>(filePath: string): Promise<T | undefined> {
    const file = Bun.file(filePath);

    if (!(await file.exists())) return undefined;

    // SAFETY: these files are written by this module with the same types.
    return (await file.json()) as T;
}

export async function writeLiveScan(
    dataDir: string,
    live: LiveScanSnapshot,
): Promise<void> {
    await mkdir(dataDir, { recursive: true });
    await writeJsonFile(join(dataDir, LIVE_SCAN_FILE), live);
}

export async function readLiveScan(
    dataDir: string,
): Promise<LiveScanSnapshot | undefined> {
    return await readJsonFile<LiveScanSnapshot>(join(dataDir, LIVE_SCAN_FILE));
}

export async function writeNewListingsTracker(
    dataDir: string,
    tracker: NewListingsTracker,
): Promise<void> {
    await mkdir(dataDir, { recursive: true });
    await writeJsonFile(join(dataDir, NEW_LISTINGS_FILE), tracker);
}

export async function readNewListingsTracker(
    dataDir: string,
): Promise<NewListingsTracker | undefined> {
    return await readJsonFile<NewListingsTracker>(
        join(dataDir, NEW_LISTINGS_FILE),
    );
}

/** Convert a snapshot's unlisted pairs into tracker entries (for `--import`). */
export function unlistedTrackerEntries(
    unlisted: readonly SnapshotUnlistedPair[],
    now: Date = new Date(),
): TrackedListing[] {
    const nowIso = now.toISOString();

    return unlisted.map((item) => {
        const entry: TrackedListing = {
            exchangeSlug: item.exchangeSlug,
            ticker: upper(item.ticker),
            kind: item.kind,
            quoteCurrencyId: item.quoteCurrencyId,
            firstSeenAt: nowIso,
            lastSeenAt: nowIso,
            cmcStatus: item.cmcStatus,
            cmcCandidates: item.cmcCandidates,
            assigned: false,
        };

        if (item.name) entry.name = item.name;

        return entry;
    });
}

/** Merge snapshot-unlisted entries into a tracker, preserving first-seen dates. */
export function mergeTrackerEntries(
    previous: NewListingsTracker | undefined,
    entries: readonly TrackedListing[],
    now: Date = new Date(),
): NewListingsTracker {
    const nowIso = now.toISOString();

    const byKey = new Map<string, TrackedListing>();

    for (const entry of previous?.entries ?? []) {
        byKey.set(trackerKey(entry.exchangeSlug, entry.ticker), entry);
    }

    for (const entry of entries) {
        const key = trackerKey(entry.exchangeSlug, entry.ticker);
        const existing = byKey.get(key);

        if (existing) {
            byKey.set(key, {
                ...existing,
                lastSeenAt: nowIso,
                cmcStatus: entry.cmcStatus,
                cmcCandidates: entry.cmcCandidates,
            });
            continue;
        }

        byKey.set(key, entry);
    }

    const sorted = [...byKey.values()].sort(
        (a, b) =>
            a.exchangeSlug.localeCompare(b.exchangeSlug) ||
            a.ticker.localeCompare(b.ticker),
    );

    return { updatedAt: nowIso, entries: sorted };
}
