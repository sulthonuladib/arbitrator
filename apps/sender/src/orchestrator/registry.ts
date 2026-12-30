import { Worker, type WorkerOptions } from "node:worker_threads";

import type { WorkerAdapterConfig } from "./reconcile";

const compiled = import.meta.path.startsWith("/$bunfs/");

export type WorkerAdapter = WorkerAdapterConfig & {
    createWorker: (options: WorkerOptions) => Worker;
};

export const workerAdapters = {
    binance: {
        slug: "binance",
        modulePath: "src/workers/orderbooks/binance.ts",
        createWorker: (options) =>
            compiled
                ? new Worker("./workers/orderbooks/binance.ts", options)
                : new Worker(
                      new URL(
                          "../workers/orderbooks/binance.ts",
                          import.meta.url,
                      ),
                      options,
                  ),
        baseCurrency: "usdt",
        maxSubscriptionsPerConnection: 100,
        supportsDynamicSubscribe: true,
    },
    gate: {
        slug: "gate",
        modulePath: "src/workers/orderbooks/gate-io.ts",
        createWorker: (options) =>
            compiled
                ? new Worker("./workers/orderbooks/gate-io.ts", options)
                : new Worker(
                      new URL(
                          "../workers/orderbooks/gate-io.ts",
                          import.meta.url,
                      ),
                      options,
                  ),
        baseCurrency: "usdt",
        maxSubscriptionsPerConnection: 100,
        supportsDynamicSubscribe: true,
    },
    indodax: {
        slug: "indodax",
        modulePath: "src/workers/orderbooks/indodax.ts",
        createWorker: (options) =>
            compiled
                ? new Worker("./workers/orderbooks/indodax.ts", options)
                : new Worker(
                      new URL(
                          "../workers/orderbooks/indodax.ts",
                          import.meta.url,
                      ),
                      options,
                  ),
        baseCurrency: "idr",
        maxSubscriptionsPerConnection: 50,
        supportsDynamicSubscribe: true,
    },
    pintu: {
        slug: "pintu",
        modulePath: "src/workers/orderbooks/pintu.ts",
        createWorker: (options) =>
            compiled
                ? new Worker("./workers/orderbooks/pintu.ts", options)
                : new Worker(
                      new URL(
                          "../workers/orderbooks/pintu.ts",
                          import.meta.url,
                      ),
                      options,
                  ),
        baseCurrency: "idr",
        maxSubscriptionsPerConnection: 100,
        supportsDynamicSubscribe: true,
    },
    // Reku's lister slug is its CMC slug. Its socket pushes full books on
    // change only, so the worker seeds each joined coin over REST.
    "rekeningku-com": {
        slug: "rekeningku-com",
        modulePath: "src/workers/orderbooks/reku.ts",
        createWorker: (options) =>
            compiled
                ? new Worker("./workers/orderbooks/reku.ts", options)
                : new Worker(
                      new URL("../workers/orderbooks/reku.ts", import.meta.url),
                      options,
                  ),
        baseCurrency: "idr",
        // Reku lists ~45 IDR markets; one socket holds all of them.
        maxSubscriptionsPerConnection: 100,
        supportsDynamicSubscribe: true,
    },
    // Mobee is not on CMC; `mobee` is the slug cmc-collector's `--mobee` scan
    // creates. Protobuf socket with full-book pushes every ~2 s.
    mobee: {
        slug: "mobee",
        modulePath: "src/workers/orderbooks/mobee.ts",
        createWorker: (options) =>
            compiled
                ? new Worker("./workers/orderbooks/mobee.ts", options)
                : new Worker(
                      new URL(
                          "../workers/orderbooks/mobee.ts",
                          import.meta.url,
                      ),
                      options,
                  ),
        baseCurrency: "idr",
        // One socket held all ~240 IDR books in a live test; subscribes are
        // split into <1 KB frames by the worker.
        maxSubscriptionsPerConnection: 250,
        supportsDynamicSubscribe: true,
    },
    // LBank (global, USDT). Its lister slug is the CMC exchange slug.
    lbank: {
        slug: "lbank",
        modulePath: "src/workers/orderbooks/lbank.ts",
        createWorker: (options) =>
            compiled
                ? new Worker("./workers/orderbooks/lbank.ts", options)
                : new Worker(
                      new URL(
                          "../workers/orderbooks/lbank.ts",
                          import.meta.url,
                      ),
                      options,
                  ),
        baseCurrency: "usdt",
        // V3 public socket, 10 pairs per subscribe frame; 100 subscriptions on
        // one connection all streamed in a live test with no cap hit at 300.
        maxSubscriptionsPerConnection: 100,
        supportsDynamicSubscribe: true,
    },
    tokocrypto: {
        slug: "tokocrypto",
        modulePath: "src/workers/orderbooks/tokocrypto.ts",
        createWorker: (options) =>
            compiled
                ? new Worker("./workers/orderbooks/tokocrypto.ts", options)
                : new Worker(
                      new URL(
                          "../workers/orderbooks/tokocrypto.ts",
                          import.meta.url,
                      ),
                      options,
                  ),
        baseCurrency: "idr",
        // Tokocrypto lists ~40 IDR markets (two sockets each, 1024 streams per
        // socket), so one worker holds the whole venue.
        maxSubscriptionsPerConnection: 100,
        supportsDynamicSubscribe: true,
    },
    kucoin: {
        slug: "kucoin",
        modulePath: "src/workers/orderbooks/kucoin.ts",
        createWorker: (options) =>
            compiled
                ? new Worker("./workers/orderbooks/kucoin.ts", options)
                : new Worker(
                      new URL(
                          "../workers/orderbooks/kucoin.ts",
                          import.meta.url,
                      ),
                      options,
                  ),
        baseCurrency: "usdt",
        // The SDK resubscribes with one message per coin, all at once, and KuCoin
        // allows 100 messages per 10 s: stay under that after a reconnect.
        maxSubscriptionsPerConnection: 80,
        supportsDynamicSubscribe: true,
    },
    // Pluang is not on CMC; `pluang` is the slug cmc-collector's `--pluang`
    // scan creates. Signed socket.io carrying full 10-level books.
    pluang: {
        slug: "pluang",
        modulePath: "src/workers/orderbooks/pluang.ts",
        createWorker: (options) =>
            compiled
                ? new Worker("./workers/orderbooks/pluang.ts", options)
                : new Worker(
                      new URL(
                          "../workers/orderbooks/pluang.ts",
                          import.meta.url,
                      ),
                      options,
                  ),
        baseCurrency: "idr",
        // A connection holds 4 orderbook topics, so the worker opens one socket
        // per 4 books; 100 symbols per thread keeps that at ~25 sockets.
        maxSubscriptionsPerConnection: 100,
        supportsDynamicSubscribe: true,
    },
    mexc: {
        slug: "mexc",
        modulePath: "src/workers/orderbooks/mexc.ts",
        createWorker: (options) =>
            compiled
                ? new Worker("./workers/orderbooks/mexc.ts", options)
                : new Worker(
                      new URL("../workers/orderbooks/mexc.ts", import.meta.url),
                      options,
                  ),
        baseCurrency: "usdt",
        // MEXC's documented cap for one connection.
        maxSubscriptionsPerConnection: 30,
        supportsDynamicSubscribe: true,
    },
    // okx, bitget and bybit stream snapshot + incremental updates; each worker
    // keeps a local book per symbol (see `workers/book-stream.ts`).
    okx: {
        slug: "okx",
        modulePath: "src/workers/orderbooks/okx.ts",
        createWorker: (options) =>
            compiled
                ? new Worker("./workers/orderbooks/okx.ts", options)
                : new Worker(
                      new URL("../workers/orderbooks/okx.ts", import.meta.url),
                      options,
                  ),
        baseCurrency: "usdt",
        maxSubscriptionsPerConnection: 100,
        supportsDynamicSubscribe: true,
    },
    bitget: {
        slug: "bitget",
        modulePath: "src/workers/orderbooks/bitget.ts",
        createWorker: (options) =>
            compiled
                ? new Worker("./workers/orderbooks/bitget.ts", options)
                : new Worker(
                      new URL(
                          "../workers/orderbooks/bitget.ts",
                          import.meta.url,
                      ),
                      options,
                  ),
        baseCurrency: "usdt",
        // Bitget recommends fewer than 50 channels per connection.
        maxSubscriptionsPerConnection: 45,
        supportsDynamicSubscribe: true,
    },
    bybit: {
        slug: "bybit",
        modulePath: "src/workers/orderbooks/bybit.ts",
        createWorker: (options) =>
            compiled
                ? new Worker("./workers/orderbooks/bybit.ts", options)
                : new Worker(
                      new URL(
                          "../workers/orderbooks/bybit.ts",
                          import.meta.url,
                      ),
                      options,
                  ),
        baseCurrency: "usdt",
        maxSubscriptionsPerConnection: 100,
        supportsDynamicSubscribe: true,
    },
    // HTX (formerly Huobi). Its lister slug is the CMC exchange slug `htx`.
    // MBP 400 incremental updates over the gzipped `/feed` socket.
    htx: {
        slug: "htx",
        modulePath: "src/workers/orderbooks/htx.ts",
        createWorker: (options) =>
            compiled
                ? new Worker("./workers/orderbooks/htx.ts", options)
                : new Worker(
                      new URL("../workers/orderbooks/htx.ts", import.meta.url),
                      options,
                  ),
        baseCurrency: "usdt",
        // MBP 400 supports all spot pairs; leave headroom under HTX's
        // 50 requests/s per-connection limit for subscribe + snapshot frames.
        maxSubscriptionsPerConnection: 100,
        supportsDynamicSubscribe: true,
    },
    // Aster, an orderbook DEX. Its lister slug is the CMC exchange slug.
    "aster-pro": {
        slug: "aster-pro",
        modulePath: "src/workers/orderbooks/aster.ts",
        createWorker: (options) =>
            compiled
                ? new Worker("./workers/orderbooks/aster.ts", options)
                : new Worker(
                      new URL(
                          "../workers/orderbooks/aster.ts",
                          import.meta.url,
                      ),
                      options,
                  ),
        baseCurrency: "usdt",
        // All ~70 USDT markets streamed on one connection in a live test.
        maxSubscriptionsPerConnection: 100,
        supportsDynamicSubscribe: true,
    },
} satisfies Record<string, WorkerAdapter>;

/** Lookup by an arbitrary slug (a lister slug may have no worker). */
const AdaptersBySlug: ReadonlyMap<string, WorkerAdapter> = new Map(
    Object.entries(workerAdapters),
);

export function getWorkerAdapter(slug: string): WorkerAdapter | undefined {
    return AdaptersBySlug.get(slug);
}
