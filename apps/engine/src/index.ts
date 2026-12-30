import {
    type BestPrices,
    BestPricesKey,
    decodeBestPrices,
    decodeBook,
    decodeSettings,
    decodeVolumeSignals,
    DEFAULT_SETTINGS,
    lastPriceKey,
    liveBooksSchema,
    type OpportunityLeg,
    OpportunityLegsKey,
    opportunityLegsSchema,
    OrderbooksKey,
    SettingsKey,
    SIGNAL_SIZES,
    type StoredBook,
    type VolumeSignals,
    VolumeSignalsKey,
} from "@arbitrator/contracts";
import { senderUrl } from "@arbitrator/env-loader";
import { createLogger } from "@arbitrator/logger";
import { lister } from "@arbitrator/sdk";
import { redis } from "bun";
import { Value } from "typebox/value";

import { LiveCoins } from "./live-coins";
import { OpenGaps } from "./open-gaps";
import { restoreGaps, search } from "./search";

const logger = createLogger("arbitrator/engine");

/** How often every route is searched. */
const SEARCH_INTERVAL_MS = 1000;
const LIVE_BOOKS_INTERVAL_MS = 2000;
const ROUTES_INTERVAL_MS = 5000;
const EXCHANGES_INTERVAL_MS = 60_000;
const STATS_INTERVAL_MS = 10_000;

/** Results older than this are gone: the engine has stopped. */
const RESULTS_TTL_SECONDS = 10;

const REQUEST_TIMEOUT_MS = 5000;
const LISTER_RETRY_MS = 2000;

type Exchange = { slug: string; idr: boolean };

const live = new LiveCoins();
const gaps = new OpenGaps();

let exchanges = new Map<number, Exchange>();
let idBySlug = new Map<string, number>();
let legs: OpportunityLeg[] = [];
let storedLegs: string | null = null;

/** Rupiah per USDT: Indodax's last price, which lister keeps in Redis. */
let rate: number | undefined;

/** The smallest trade to look for, in Rupiah: the setting of that name. */
let minimumSearchVolume: number = DEFAULT_SETTINGS.minimumSearchVolume;

const stats = { passes: 0, msTotal: 0, msMax: 0, candidates: 0, signals: 0 };

async function loadExchanges(): Promise<void> {
    const { data, error } = await lister.exchange.get({ query: { limit: -1 } });

    if (error) throw new Error(`lister answered ${error.status}`);
    exchanges = new Map(
        data.data.map((row) => [
            row.id,
            { slug: row.slug, idr: row.baseCurrency === "idr" },
        ]),
    );
    idBySlug = new Map(data.data.map((row) => [row.slug, row.id]));
}

/** The routes lister worked out for the started exchanges. */
async function loadLegs(): Promise<void> {
    const raw = await redis.get(OpportunityLegsKey);

    if (raw === storedLegs) return;
    const parsed: unknown = raw === null ? [] : JSON.parse(raw);

    if (!Value.Check(opportunityLegsSchema, parsed)) {
        throw new Error(`malformed ${OpportunityLegsKey}`);
    }

    storedLegs = raw;
    legs = parsed;
    logger.info(`searching ${legs.length} routes`);
}

async function loadLiveBooks(): Promise<void> {
    const response = await fetch(`${senderUrl()}/books`, {
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });

    if (!response.ok) throw new Error(`sender answered ${response.status}`);
    const body: unknown = await response.json();

    if (!Value.Check(liveBooksSchema, body)) {
        throw new Error("unexpected answer from sender");
    }

    live.update(body.exchanges, idBySlug, Date.now());
}

async function loadRate(): Promise<void> {
    const value = Number((await redis.get(lastPriceKey("usdt"))) ?? Number.NaN);

    // Keep the last good one: it changes little, and lister refreshes it.
    if (Number.isFinite(value) && value > 0) rate = value;
}

async function loadSettings(): Promise<void> {
    const settings = decodeSettings(await redis.get(SettingsKey));

    // Keep the last good one, as with the rate.
    if (!settings || settings.minimumSearchVolume === minimumSearchVolume) {
        return;
    }

    minimumSearchVolume = settings.minimumSearchVolume;
    logger.info(`searching from ${minimumSearchVolume} Rupiah`);
}

async function loadPrices(): Promise<Map<string, BestPrices>> {
    const prices = new Map<string, BestPrices>();
    const stored = await redis.hgetall(BestPricesKey);

    for (const [field, value] of Object.entries(stored)) {
        const best = decodeBestPrices(value);

        if (best) prices.set(field, best);
    }

    return prices;
}

async function loadBooks(fields: string[]): Promise<Map<string, StoredBook>> {
    const books = new Map<string, StoredBook>();

    if (fields.length === 0) return books;
    const stored = await redis.hmget(OrderbooksKey, fields);

    for (const [index, field] of fields.entries()) {
        const book = decodeBook(stored[index] ?? null);

        if (book) books.set(field, book);
    }

    return books;
}

async function searchOnce(): Promise<void> {
    const startedAt = performance.now();

    const [prices] = await Promise.all([
        loadPrices(),
        loadRate(),
        loadSettings(),
    ]);

    const usdtRate = rate;

    if (usdtRate === undefined) {
        logger.warn("no USDT price from lister yet; waiting for it");

        return;
    }

    const now = Date.now();

    const { signals, candidates } = await search({
        legs,
        prices,
        rateOf: (exchangeId) => {
            const exchange = exchanges.get(exchangeId);

            if (!exchange) return undefined;

            return exchange.idr ? 1 : usdtRate;
        },
        live,
        gaps,
        minSize: minimumSearchVolume,
        loadBooks,
        now,
    });

    const results: VolumeSignals = {
        computedAt: now,
        rate: usdtRate,
        sizes: [...SIGNAL_SIZES],
        signals,
    };

    await redis.set(
        VolumeSignalsKey,
        JSON.stringify(results),
        "EX",
        RESULTS_TTL_SECONDS,
    );

    const ms = performance.now() - startedAt;
    stats.passes += 1;
    stats.msTotal += ms;
    stats.msMax = Math.max(stats.msMax, ms);
    stats.candidates = candidates;
    stats.signals = signals.length;
}

const messageOf = (cause: unknown): string =>
    cause instanceof Error ? cause.message : String(cause);

/** Run a task forever, one run at a time; a failed run is logged and retried. */
async function repeat(
    name: string,
    intervalMs: number,
    task: () => Promise<void>,
): Promise<never> {
    while (true) {
        const startedAt = performance.now();

        try {
            await task();
        } catch (cause) {
            logger.warn(`${name} failed: ${messageOf(cause)}`);
        }

        const spentMs = performance.now() - startedAt;
        await Bun.sleep(Math.max(0, intervalMs - spentMs));
    }
}

/** Nothing can be searched without the exchanges, so wait for lister. */
async function waitForExchanges(): Promise<void> {
    while (exchanges.size === 0) {
        try {
            await loadExchanges();
        } catch (cause) {
            logger.warn(`waiting for lister: ${messageOf(cause)}`);
        }

        if (exchanges.size === 0) await Bun.sleep(LISTER_RETRY_MS);
    }
}

function logStats(): void {
    if (stats.passes === 0) return;
    logger.info(
        `${stats.signals} signals from ${stats.candidates} gaps in ${legs.length} routes, ` +
            `pass avg ${Math.round(stats.msTotal / stats.passes)} ms max ${Math.round(stats.msMax)} ms`,
    );
    stats.passes = 0;
    stats.msTotal = 0;
    stats.msMax = 0;
}

await waitForExchanges();

const previous = decodeVolumeSignals(
    await redis.get(VolumeSignalsKey).catch(() => null),
);

if (previous) restoreGaps(gaps, previous.signals, Date.now());

// So the first pass does not start from nothing; both are repeated below.
await Promise.allSettled([loadLiveBooks(), loadLegs()]);

setInterval(logStats, STATS_INTERVAL_MS);

void repeat("loading exchanges", EXCHANGES_INTERVAL_MS, loadExchanges);

void repeat("loading live books", LIVE_BOOKS_INTERVAL_MS, loadLiveBooks);

void repeat("loading routes", ROUTES_INTERVAL_MS, loadLegs);

void repeat("search", SEARCH_INTERVAL_MS, searchOnce);
