import {
    lastPriceKey,
    type NormalizedOrderbookEvent,
    normalizedOrderbookSchema,
    Queues,
} from "@arbitrator/contracts";
import { Opportunity } from "@arbitrator/lister/core/opportunity/opportunity";
import { createLogger } from "@arbitrator/logger";
import { type Delivery, subscribe } from "@arbitrator/messaging";
import { formatEdenError, lister } from "@arbitrator/sdk";
import { redis } from "bun";
import { Value } from "typebox/value";

import { multiplierFor } from "./multiplier";

const logger = createLogger("arbitrator/receiver");

const exchangeSlugIdMap = new Map<string, number>();

/** Exchanges that already quote prices in IDR (e.g. Indodax). */
const idrExchangeSlugs = new Set<string>();

/**
 * `${exchangeId}:${cmcId}` -> how many tokens one unit of that market's ticker
 * is priced in (`1000SATS` → 1000, `1MBABYDOGE` → 1e6, everything else → 1).
 */
const multiplierByMarket = new Map<string, number>();

const marketKey = (exchangeId: number, cmcId: number) =>
    `${exchangeId}:${cmcId}`;

/**
 * How often lister's exchange list is re-read. An exchange added while the
 * receiver runs (a `--pintu`/`--mobee` import) gets its queue consumed within
 * this interval instead of waiting for a restart.
 */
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

/**
 * Rebuild the per-market ticker multipliers from lister.
 *
 * Market rows carry the exchange ticker but not the coin, so the coin list is
 * what distinguishes `1000SATS` (batches of SATS) from a coin that is itself
 * called `1000SATS` (`multiplierFor`). `undefined` means lister is unreachable
 * or the trial read failed; the caller keeps the current table.
 */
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

/**
 * USDT/IDR rate, read straight from Redis where the lister's last-price cron
 * writes it. Cached in-process so the hot path never pays a round trip; a
 * failed read keeps the last good rate rather than zeroing every price.
 */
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

/**
 * Convert one snapshot to per-token IDR prices.
 *
 * `multiplier` is how many tokens the market's ticker is priced in (see
 * `./multiplier`): `1000CAT` quotes `price` for 1000 CAT, so the price is
 * divided by 1000 to get the per-token price every other venue is quoted in.
 */
export async function convertPrice(
    orderbook: NormalizedOrderbookEvent,
    multiplier = 1,
): Promise<NormalizedOrderbookEvent> {
    // IDR-quoted exchanges (e.g. Indodax) already publish prices in IDR and
    // volumes as IDR notional, so there is nothing to convert: only the batched
    // ticker needs normalizing. The notional is multiplier-independent (it is
    // `price × quantity` in whatever unit the venue quotes), so it is kept.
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

    // USDT-quoted books publish `[price per `multiplier` tokens, quantity in
    // `multiplier` tokens]`. Dividing the price is what makes it per-token; the
    // quantity is scaled by the same factor so `price × quantity` — the IDR
    // notional the volume search accumulates — is unchanged by the
    // normalization.
    for (const side of [orderbook.asks, orderbook.bids]) {
        for (let i = 0, len = side.length; i < len; i++) {
            const level = side[i]!;
            level[0] = (level[0] / multiplier) * idrPrice;
            level[1] *= multiplier;
        }
    }

    return orderbook;
}

// const SEARCH_VOLUME_TARGET = 10_000_000;
const SEARCH_VOLUME_TARGET = 2_000_000;

export function searchOrderbook(
    orderbook: NormalizedOrderbookEvent,
): SearchedOrderbook {
    const bids = orderbook.bids;
    const asks = orderbook.asks;

    // IDR-quoted exchanges publish `[price, idr_volume]`, so the second value is
    // already the IDR notional. USDT-quoted books are converted to IDR and carry
    // base volume, so their product is the IDR notional.
    const isIdrQuoted = idrExchangeSlugs.has(orderbook.exchange);

    let buyVolume = 0;
    let buyPrice = 0;

    for (let i = 0, len = bids.length; i < len; i++) {
        const level = bids[i]!;

        buyVolume += isIdrQuoted ? level[1] : level[0] * level[1];

        if (buyVolume >= SEARCH_VOLUME_TARGET) {
            buyPrice = level[0];
            break;
        }
    }

    let sellVolume = 0;
    let sellPrice = 0;

    for (let i = 0, len = asks.length; i < len; i++) {
        const level = asks[i]!;

        sellVolume += isIdrQuoted ? level[1] : level[0] * level[1];

        if (sellVolume >= SEARCH_VOLUME_TARGET) {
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

async function processOrderbook(
    orderbook: NormalizedOrderbookEvent,
    exchangeId: number,
    multiplier = 1,
) {
    const converted = await convertPrice(orderbook, multiplier);
    const searched = searchOrderbook(converted);

    await Promise.all([
        Opportunity.updateBuySide({
            exchangeId,
            cmcId: searched.cmcId,
            price: searched.sellPrice,
            volume: searched.sellVolume,
        }),
        Opportunity.updateSellSide({
            cmcId: searched.cmcId,
            price: searched.buyPrice,
            volume: searched.buyVolume,
            exchangeId,
        }),
    ]);
}

/**
 * Validate one delivery. A poison payload or an unknown exchange is acked
 * and dropped (redelivery cannot fix it); `undefined` means nothing to do.
 */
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

/** Write one snapshot's opportunity legs. */
async function writeOrderbook(
    orderbook: NormalizedOrderbookEvent,
    exchangeId: number,
): Promise<void> {
    // Tickers that quote a batch instead of one token (`1000SATS`,
    // `1MBABYDOGE`, on Binance and Pluang alike) are divided by their batch
    // size so every venue is compared per token. The rest are quoted as-is.
    const multiplier =
        multiplierByMarket.get(marketKey(exchangeId, orderbook.cmcId)) ?? 1;

    await processOrderbook(orderbook, exchangeId, multiplier);
}

// One durable queue per exchange (`arbitrator.orderbook.<exchange>`), declared
// by the receiver on startup and never auto-deleted. Sender workers send
// straight to their exchange's queue, so a slow exchange cannot head-of-line
// block the others and the broker keeps a per-exchange backlog while no
// receiver is up. `main.ts` runs one of these per CPU, so every process competes
// on every queue.
//
// Only the newest book of a coin matters, and a busy exchange publishes one per
// coin per second (LBank: ~800/s), more than one DB write per message can keep
// up with. So each consumer **conflates**: it holds at most one unprocessed book
// per coin, and a newer book acks and replaces the older one (which is then
// worthless). `WRITERS_PER_QUEUE` writers drain the latest books concurrently.
// A backlog therefore collapses to one write per coin instead of being replayed.
//
// The exchange list is re-read every `EXCHANGE_REFRESH_MS`: a new exchange gets
// a consumer, so its backlog drains without a restart. A removed exchange keeps
// its consumer; its messages are dropped as unknown (see `readOrderbook`).
const consumedSlugs = new Set<string>();

/** Unacked deliveries per queue: enough to hold the latest book of every coin. */
const QUEUE_PREFETCH = 2000;

/** Concurrent DB writers per queue. */
const WRITERS_PER_QUEUE = 8;

/** A failed write is retried by redelivery after this pause (no hot loop). */
const WRITE_RETRY_DELAY_MS = 1000;

type PendingBook = {
    delivery: Delivery;
    orderbook: NormalizedOrderbookEvent;
    exchangeId: number;
};

function consume(slug: string): void {
    if (consumedSlugs.has(slug)) return;
    consumedSlugs.add(slug);

    const queue = Queues.orderbookFor(slug);

    const consumer = subscribe({
        queue,
        prefetch: QUEUE_PREFETCH,
        durable: true,
    });

    /** cmcId -> newest book not yet written (insertion order = oldest first). */
    const pending = new Map<number, PendingBook>();
    /** Coins with a write in flight: one write per coin at a time, in order. */
    const writing = new Set<number>();
    let writers = 0;

    /** The oldest waiting book whose coin is not being written. */
    const takeNext = (): PendingBook | undefined => {
        for (const [cmcId, book] of pending) {
            if (writing.has(cmcId)) continue;
            pending.delete(cmcId);

            return book;
        }

        return undefined;
    };

    const drain = async (): Promise<void> => {
        writers += 1;

        try {
            for (let book = takeNext(); book; book = takeNext()) {
                const { cmcId } = book.orderbook;
                writing.add(cmcId);

                try {
                    await writeOrderbook(book.orderbook, book.exchangeId);
                    book.delivery.ack();
                } catch (cause) {
                    // Ack only after a successful write: hand it back to the
                    // broker, unless a newer book of the coin already arrived.
                    logger.error(
                        `write failed for ${slug} cmc:${cmcId}: ${formatEdenError(cause)}`,
                    );
                    await Bun.sleep(WRITE_RETRY_DELAY_MS);

                    if (pending.has(cmcId)) book.delivery.ack();
                    else book.delivery.nack(true);
                } finally {
                    writing.delete(cmcId);
                }
            }
        } finally {
            writers -= 1;
        }
    };

    logger.info(`receiver-${process.pid} listening on ${queue}`);

    void (async () => {
        for await (const delivery of consumer) {
            const read = readOrderbook(delivery);

            if (!read) continue;
            const { cmcId } = read.orderbook;

            // A newer book makes the waiting one worthless: drop it now.
            pending.get(cmcId)?.delivery.ack();
            pending.delete(cmcId);
            pending.set(cmcId, { delivery, ...read });

            if (writers < WRITERS_PER_QUEUE) void drain();
        }
    })();
}

for (const slug of exchangeSlugIdMap.keys()) consume(slug);

setInterval(async () => {
    const exchanges = await loadExchanges();

    if (!exchanges) {
        logger.warn("exchange refresh failed; keeping the current list");

        return;
    }

    applyExchanges(exchanges);

    for (const exchange of exchanges) consume(exchange.slug);

    // A market assigned while the receiver runs (`--pintu`, `--mobee`) may
    // carry a batched ticker, so the multiplier table is refreshed alongside.
    const multipliers = await loadMultipliers();

    if (!multipliers) {
        logger.warn("multiplier refresh failed; keeping the current table");

        return;
    }

    applyMultipliers(multipliers);
}, EXCHANGE_REFRESH_MS);
