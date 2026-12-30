import {
    bestPrices,
    BestPricesKey,
    decodeSettings,
    DEFAULT_SETTINGS,
    encodeBestPrices,
    encodeBook,
    encodeQuote,
    lastPriceKey,
    type NormalizedOrderbookEvent,
    normalizedOrderbookSchema,
    type OpportunityQuote,
    OpportunityQuotesKey,
    OrderbooksKey,
    quoteField,
    Queues,
    SettingsChannel,
    SettingsKey,
    type Settings,
    type StoredBook,
} from "@arbitrator/contracts";
import { createLogger } from "@arbitrator/logger";
import { type Delivery, subscribe } from "@arbitrator/messaging";
import { lister } from "@arbitrator/sdk";
import { redis } from "bun";
import { Value } from "typebox/value";

import { multiplierFor } from "./multiplier";
import { toStoredBook } from "./stored-book";

const logger = createLogger("arbitrator/receiver");

const exchangeSlugIdMap = new Map<string, number>();

/** Exchanges that already quote prices in IDR (e.g. Indodax). */
const idrExchangeSlugs = new Set<string>();

const multiplierByMarket = new Map<string, number>();

const marketKey = (exchangeId: number, cmcId: number) =>
    `${exchangeId}:${cmcId}`;

const EXCHANGE_REFRESH_MS = 60_000;

type ExchangeRow = { id: number; slug: string; baseCurrency: string };

type CoinRow = { id: number; cmcId: number; symbol: string };

/** Read every exchange from lister; `undefined` when lister is unreachable. */
async function loadExchanges(): Promise<ExchangeRow[] | undefined> {
    try {
        const result = await lister.exchange.get({ query: { limit: -1 } });

        return result.error ? undefined : result.data.data;
    } catch {
        return undefined;
    }
}

/** Rebuild the slug -> id and IDR-quoted lookups from a fresh list. */
function applyExchanges(exchanges: ExchangeRow[]): void {
    exchangeSlugIdMap.clear();
    idrExchangeSlugs.clear();

    for (const exchange of exchanges) {
        exchangeSlugIdMap.set(exchange.slug, exchange.id);

        if (exchange.baseCurrency === "idr")
            idrExchangeSlugs.add(exchange.slug);
    }
}

async function loadMultipliers(): Promise<Map<string, number> | undefined> {
    try {
        const [markets, coins] = await Promise.all([
            lister.market.get({ query: {} }),
            lister.cryptocurrency.get({ query: { limit: -1 } }),
        ]);

        if (markets.error || coins.error) return undefined;

        const coinById = new Map<number, CoinRow>();

        for (const coin of coins.data.data) coinById.set(coin.id, coin);

        const multipliers = new Map<string, number>();

        for (const market of markets.data) {
            const coin = coinById.get(market.cryptocurrencyId);

            if (coin === undefined) continue;

            const multiplier = multiplierFor(
                market.exchangeSymbol,
                coin.symbol,
            );

            if (multiplier === 1) continue;
            multipliers.set(
                marketKey(market.exchangeId, coin.cmcId),
                multiplier,
            );
        }

        return multipliers;
    } catch {
        return undefined;
    }
}

/** Replace the ticker-multiplier table with a freshly loaded one. */
function applyMultipliers(multipliers: Map<string, number>): void {
    multiplierByMarket.clear();

    for (const [key, value] of multipliers) multiplierByMarket.set(key, value);
}

const initialExchanges = await loadExchanges();

if (!initialExchanges) {
    process.exit(1);
}

applyExchanges(initialExchanges);

const initialMultipliers = await loadMultipliers();

if (initialMultipliers) {
    applyMultipliers(initialMultipliers);
    logger.info(`loaded ${multiplierByMarket.size} batched-quote markets`);
} else {
    logger.warn(
        "failed to load market multipliers; quoting every ticker as-is",
    );
}

/** Symbol whose last price is the USDT/IDR conversion rate. */
const IDR_SYMBOL = "usdt";
const IDR_FALLBACK = 17869;
const CACHED_IDR_TTL = 1000 * 60 * 5;
let cachedIdrPrice: number = IDR_FALLBACK;
let cachedAt: number = 0;

export async function getIdrPrice(): Promise<number> {
    const now = Date.now();

    if (now - cachedAt < CACHED_IDR_TTL) {
        return cachedIdrPrice;
    }

    try {
        const value = await redis.get(lastPriceKey(IDR_SYMBOL));
        const price = value === null ? Number.NaN : Number(value);

        if (Number.isFinite(price) && price > 0) {
            cachedIdrPrice = price;
        } else {
            logger.warn(`ignoring invalid idr price from redis: ${value}`);
        }
    } catch (error) {
        logger.warn(
            `idr price read failed, keeping ${cachedIdrPrice}: ${String(error)}`,
        );
    }

    cachedAt = now;

    return cachedIdrPrice;
}

export type SearchedOrderbook = {
    cmcId: number;
    buyPrice: number;
    sellPrice: number;
    buyVolume: number;
    sellVolume: number;
};

export async function convertPrice(
    orderbook: NormalizedOrderbookEvent,
    multiplier = 1,
): Promise<NormalizedOrderbookEvent> {
    if (idrExchangeSlugs.has(orderbook.exchange)) {
        if (multiplier === 1) return orderbook;

        for (const side of [orderbook.asks, orderbook.bids]) {
            for (let i = 0, len = side.length; i < len; i++) {
                side[i]![0] /= multiplier;
            }
        }

        return orderbook;
    }

    const idrPrice = await getIdrPrice();

    for (const side of [orderbook.asks, orderbook.bids]) {
        for (let i = 0, len = side.length; i < len; i++) {
            const level = side[i]!;
            level[0] = (level[0] / multiplier) * idrPrice;
            level[1] *= multiplier;
        }
    }

    return orderbook;
}

let minimumSearchVolume: number = DEFAULT_SETTINGS.minimumSearchVolume;

function applySettings(settings: Settings): void {
    if (settings.minimumSearchVolume === minimumSearchVolume) return;

    logger.info(
        `minimum search volume set to ${settings.minimumSearchVolume} Rupiah`,
    );
    minimumSearchVolume = settings.minimumSearchVolume;
}

async function loadSettings(): Promise<void> {
    try {
        const raw = await redis.get(SettingsKey);
        const settings = decodeSettings(raw);

        if (settings) applySettings(settings);
        else if (raw !== null) logger.warn(`ignoring invalid ${SettingsKey}`);
    } catch (error) {
        logger.warn(`settings read failed: ${String(error)}`);
    }
}

let settingsSubscriber: Awaited<ReturnType<typeof redis.duplicate>> | undefined;

async function listenForSettings(): Promise<void> {
    if (settingsSubscriber) return;

    try {
        const subscriber = await redis.duplicate();

        settingsSubscriber = subscriber;
        await subscriber.subscribe(SettingsChannel, (message) => {
            const settings = decodeSettings(message);

            if (!settings) {
                logger.warn(
                    `ignoring invalid settings event on ${SettingsChannel}`,
                );

                return;
            }

            applySettings(settings);
        });
        logger.info(`listening for settings changes on ${SettingsChannel}`);
    } catch (error) {
        logger.warn(
            `settings listener failed, falling back to refresh: ${String(error)}`,
        );
    }
}

export function searchOrderbook(
    orderbook: NormalizedOrderbookEvent,
    volumeTarget = minimumSearchVolume,
): SearchedOrderbook {
    const bids = orderbook.bids;
    const asks = orderbook.asks;

    const isIdrQuoted = idrExchangeSlugs.has(orderbook.exchange);

    let buyVolume = 0;
    let buyPrice = 0;

    for (let i = 0, len = bids.length; i < len; i++) {
        const level = bids[i]!;

        buyVolume += isIdrQuoted ? level[1] : level[0] * level[1];

        if (buyVolume >= volumeTarget) {
            buyPrice = level[0];
            break;
        }
    }

    let sellVolume = 0;
    let sellPrice = 0;

    for (let i = 0, len = asks.length; i < len; i++) {
        const level = asks[i]!;

        sellVolume += isIdrQuoted ? level[1] : level[0] * level[1];

        if (sellVolume >= volumeTarget) {
            sellPrice = level[0];
            break;
        }
    }

    return {
        cmcId: orderbook.cmcId,
        buyPrice,
        sellPrice,
        buyVolume,
        sellVolume,
    };
}

function readOrderbook(
    delivery: Delivery,
): { orderbook: NormalizedOrderbookEvent; exchangeId: number } | undefined {
    const orderbook = delivery.json();

    if (!Value.Check(normalizedOrderbookSchema, orderbook)) {
        logger.warn("dropping an orderbook that does not match its schema");
        delivery.ack();

        return undefined;
    }

    // The sender carries the canonical exchange identity on the payload, so we
    // never parse routing-key tokens here.
    const exchangeId = exchangeSlugIdMap.get(orderbook.exchange);

    if (exchangeId === undefined) {
        logger.warn(
            `dropping orderbook for unknown exchange: ${orderbook.exchange}`,
        );
        delivery.ack();

        return undefined;
    }

    return { orderbook, exchangeId };
}

/* -------------------------------------------------------------------------- */
/* Sharding                                                                   */
/* -------------------------------------------------------------------------- */

/** This worker's slice of the exchanges: `index` of `count` shards. */
type Shard = { index: number; count: number };

/** `--shard=<index>/<count>`; absent means one worker owns every exchange. */
function readShard(): Shard {
    const arg = process.argv.find((value) => value.startsWith("--shard="));

    if (arg === undefined) return { index: 0, count: 1 };

    const [index, count] = arg.slice("--shard=".length).split("/").map(Number);

    if (
        !Number.isInteger(index) ||
        !Number.isInteger(count) ||
        count! < 1 ||
        index! < 0 ||
        index! >= count!
    ) {
        logger.error(`invalid ${arg}; expected --shard=<index>/<count>`);
        process.exit(1);
    }

    return { index: index!, count: count! };
}

const shard = readShard();

/** FNV-1a of the slug: stable across processes and exchange-list refreshes. */
function shardOf(slug: string): number {
    let hash = 0x811c9dc5;

    for (let i = 0; i < slug.length; i++) {
        hash ^= slug.charCodeAt(i);
        hash = Math.imul(hash, 0x01000193);
    }

    return (hash >>> 0) % shard.count;
}

/* -------------------------------------------------------------------------- */
/* Conflate + write                                                           */
/* -------------------------------------------------------------------------- */

const QUEUE_PREFETCH = 4000;

/** A failed batch is retried after this pause (no hot loop). */
const WRITE_RETRY_DELAY_MS = 1000;

/** How often the writer logs its throughput and lag. */
const STATS_INTERVAL_MS = 10_000;

type PendingBook = {
    delivery: Delivery;
    orderbook: NormalizedOrderbookEvent;
    exchangeId: number;
    /** `performance.now()` at delivery: the start of the receiver-side lag. */
    receivedAt: number;
    /** The book as it is stored; set before quoting converts it in place. */
    stored?: StoredBook;
    /** Set once quoted, so a retried book is not converted twice. */
    quote?: OpportunityQuote;
};

/** Hash field -> newest book not yet in a batch. */
const pending = new Map<string, PendingBook>();

let writing = false;

const stats = {
    flushes: 0,
    written: 0,
    superseded: 0,
    failedFlushes: 0,
    maxBatch: 0,
    flushMsTotal: 0,
    maxFlushMs: 0,
    lagMsTotal: 0,
    maxLagMs: 0,
};

function resetStats(): void {
    stats.flushes = 0;
    stats.written = 0;
    stats.superseded = 0;
    stats.failedFlushes = 0;
    stats.maxBatch = 0;
    stats.flushMsTotal = 0;
    stats.maxFlushMs = 0;
    stats.lagMsTotal = 0;
    stats.maxLagMs = 0;
}

function multiplierOf(book: PendingBook): number {
    const key = marketKey(book.exchangeId, book.orderbook.cmcId);

    return multiplierByMarket.get(key) ?? 1;
}

function storeBook(book: PendingBook): StoredBook {
    return toStoredBook(book.orderbook, {
        idrQuoted: idrExchangeSlugs.has(book.orderbook.exchange),
        multiplier: multiplierOf(book),
        at: book.delivery.sentAt ?? Date.now(),
    });
}

async function quoteOrderbook(book: PendingBook): Promise<OpportunityQuote> {
    const { exchangeId, orderbook } = book;

    const searched = searchOrderbook(
        await convertPrice(orderbook, multiplierOf(book)),
    );

    return {
        exchangeId,
        cmcId: searched.cmcId,
        buyPrice: finiteOrZero(searched.sellPrice),
        buyVolume: finiteOrZero(searched.sellVolume),
        sellPrice: finiteOrZero(searched.buyPrice),
        sellVolume: finiteOrZero(searched.buyVolume),
    };
}

/** A non-finite level is treated as "not found", like an empty side. */
function finiteOrZero(value: number): number {
    return Number.isFinite(value) ? value : 0;
}

/** Hold the newest book of its (venue, coin); ack the one it replaces. */
function enqueue(book: PendingBook): void {
    const field = quoteField(book.exchangeId, book.orderbook.cmcId);
    const previous = pending.get(field);

    if (previous) {
        previous.delivery.ack();
        stats.superseded += 1;
    }

    pending.set(field, book);

    if (!writing) {
        writing = true;
        // Let the deliveries already read off the sockets join the first batch.
        setImmediate(() => void runWriter());
    }
}

/** Write until nothing is waiting. Only one runs at a time (`writing`). */
async function runWriter(): Promise<void> {
    try {
        while (pending.size > 0) {
            const batch = [...pending.values()];
            pending.clear();
            await writeBatch(batch);
        }
    } finally {
        writing = false;
    }
}

async function writeBatch(batch: PendingBook[]): Promise<void> {
    const startedAt = performance.now();
    const books: Record<string, string> = {};
    const prices: Record<string, string> = {};
    const quotes: Record<string, string> = {};

    try {
        for (const book of batch) {
            // Before the quote: that one converts the levels in place.
            book.stored ??= storeBook(book);
            book.quote ??= await quoteOrderbook(book);
            const field = quoteField(book.quote.exchangeId, book.quote.cmcId);
            books[field] = encodeBook(book.stored);
            prices[field] = encodeBestPrices(bestPrices(book.stored));
            quotes[field] = encodeQuote(book.quote);
        }

        // Books first: whoever reads a best price finds a book as new as it.
        await Promise.all([
            redis.hset(OrderbooksKey, books),
            redis.hset(BestPricesKey, prices),
            redis.hset(OpportunityQuotesKey, quotes),
        ]);
    } catch (cause) {
        stats.failedFlushes += 1;
        logger.error(`write of ${batch.length} books failed: ${String(cause)}`);
        await Bun.sleep(WRITE_RETRY_DELAY_MS);

        // Retry each book unless a newer one of its (venue, coin) arrived.
        for (const book of batch) {
            const field = quoteField(book.exchangeId, book.orderbook.cmcId);

            if (pending.has(field)) book.delivery.ack();
            else pending.set(field, book);
        }

        return;
    }

    const committedAt = performance.now();
    const flushMs = committedAt - startedAt;

    for (const book of batch) {
        book.delivery.ack();
        const lagMs = committedAt - book.receivedAt;
        stats.lagMsTotal += lagMs;
        stats.maxLagMs = Math.max(stats.maxLagMs, lagMs);
    }

    stats.flushes += 1;
    stats.written += batch.length;
    stats.maxBatch = Math.max(stats.maxBatch, batch.length);
    stats.flushMsTotal += flushMs;
    stats.maxFlushMs = Math.max(stats.maxFlushMs, flushMs);
}

setInterval(() => {
    if (stats.flushes === 0 && stats.failedFlushes === 0) return;

    const perSecond = (count: number) =>
        Math.round((count * 1000) / STATS_INTERVAL_MS);

    const average = (total: number, count: number) =>
        count === 0 ? 0 : Math.round(total / count);

    logger.info(
        `writer[${shard.index}/${shard.count}]: ${perSecond(stats.written)} books/s in ${perSecond(stats.flushes)} writes/s ` +
            `(batch avg ${average(stats.written, stats.flushes)} max ${stats.maxBatch}), ` +
            `superseded ${perSecond(stats.superseded)}/s, ` +
            `write avg ${average(stats.flushMsTotal, stats.flushes)} ms max ${Math.round(stats.maxFlushMs)} ms, ` +
            `lag avg ${average(stats.lagMsTotal, stats.written)} ms max ${Math.round(stats.maxLagMs)} ms, ` +
            `failed ${stats.failedFlushes}, waiting ${pending.size}`,
    );
    resetStats();
}, STATS_INTERVAL_MS);

/* -------------------------------------------------------------------------- */
/* Consume                                                                    */
/* -------------------------------------------------------------------------- */

const consumedSlugs = new Set<string>();

function consume(slug: string): void {
    if (consumedSlugs.has(slug) || shardOf(slug) !== shard.index) return;
    consumedSlugs.add(slug);

    const queue = Queues.orderbookFor(slug);

    const consumer = subscribe({
        queue,
        prefetch: QUEUE_PREFETCH,
        durable: true,
    });

    logger.info(
        `receiver-${process.pid} [shard ${shard.index}/${shard.count}] listening on ${queue}`,
    );

    void (async () => {
        for await (const delivery of consumer) {
            const read = readOrderbook(delivery);

            if (!read) continue;
            enqueue({ delivery, ...read, receivedAt: performance.now() });
        }
    })();
}

await loadSettings();

void listenForSettings();

for (const slug of exchangeSlugIdMap.keys()) consume(slug);

// A new exchange is picked up by the shard it hashes to; the multiplier table
// is refreshed alongside (a new market may carry a batched ticker).
setInterval(async () => {
    // Fallback for a missed pub/sub event (e.g. while reconnecting).
    await loadSettings();

    const exchanges = await loadExchanges();

    if (!exchanges) {
        logger.warn("exchange refresh failed; keeping the current list");

        return;
    }

    applyExchanges(exchanges);

    for (const exchange of exchanges) consume(exchange.slug);

    const multipliers = await loadMultipliers();

    if (!multipliers) {
        logger.warn("multiplier refresh failed; keeping the current table");

        return;
    }

    applyMultipliers(multipliers);
}, EXCHANGE_REFRESH_MS);
