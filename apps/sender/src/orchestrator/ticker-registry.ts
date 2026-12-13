import type { WorkerAdapter } from "./registry";
import { resolveWorkerFile } from "./registry";

function ticker(
    slug: string,
    file: string,
    baseCurrency: "usdt" | "idr",
    maxSubscriptionsPerConnection: number,
): WorkerAdapter {
    return {
        slug,
        modulePath: `src/workers/tickers/${file}.ts`,
        workerFile: resolveWorkerFile(file, "tickers"),
        baseCurrency,
        maxSubscriptionsPerConnection,
        supportsDynamicSubscribe: true,
    };
}

/**
 * Ticker (last price) workers for the maker signal board. Same reconciler and
 * pool as the orderbook workers, but a separate started set: an exchange's
 * tickers run without its books. Keyed by lister slug.
 *
 * `maxSubscriptionsPerConnection` is how many coins one worker holds, so the
 * reconciler spawns another worker past it. Per-symbol venues use the limit of
 * their socket; venues whose all-coins channel is filtered locally (Indodax
 * `market:summary-24h`, Mobee `mini_ticker`, Pintu `market_tickers`, Reku
 * `market`, Tokocrypto `!miniTicker@arr`, MEXC `miniTickers` — its per-symbol
 * topic is capped at 30 per connection) hold every coin in one worker.
 */
export const tickerAdapters: Record<string, WorkerAdapter> = {
    binance: ticker("binance", "binance", "usdt", 200),
    bybit: ticker("bybit", "bybit", "usdt", 400),
    okx: ticker("okx", "okx", "usdt", 300),
    bitget: ticker("bitget", "bitget", "usdt", 300),
    gate: ticker("gate", "gate-io", "usdt", 300),
    kucoin: ticker("kucoin", "kucoin", "usdt", 300),
    mexc: ticker("mexc", "mexc", "usdt", 1000),
    lbank: ticker("lbank", "lbank", "usdt", 100),
    indodax: ticker("indodax", "indodax", "idr", 1000),
    mobee: ticker("mobee", "mobee", "idr", 1000),
    pintu: ticker("pintu", "pintu", "idr", 1000),
    "rekeningku-com": ticker("rekeningku-com", "reku", "idr", 1000),
    tokocrypto: ticker("tokocrypto", "tokocrypto", "idr", 1000),
    pluang: ticker("pluang", "pluang", "idr", 40),
};
