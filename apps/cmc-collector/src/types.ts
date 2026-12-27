import type { ExchangeBaseCurrency } from "./config";

/** What a live venue row represents; non-token products are not researched as new coins. */
export type LivePairKind = "token" | "leveraged" | "stock";

/** How a live venue ticker maps to CoinMarketCap. */
export type LiveCmcStatus = "on-cmc" | "ambiguous" | "not-on-cmc";

export type SnapshotLiveExchange = {
    slug: string;
    quoteCurrencyId: number;
    status: "ok" | "error";
    livePairs: number;
    message?: string;
};

/** A live new listing that could not be auto-imported (absent or ambiguous on CMC). */
export type SnapshotUnlistedPair = {
    exchangeSlug: string;
    ticker: string;
    name?: string;
    kind: LivePairKind;
    quoteCurrencyId: number;
    cmcStatus: "not-on-cmc" | "ambiguous";
    cmcCandidates: number;
};

/** Per-exchange outcome of checking CMC's snapshot against each exchange's own API. */
export type SnapshotLive = {
    scannedAt: string;
    exchanges: SnapshotLiveExchange[];
    /** Snapshot markets live-verified gone from their exchange (delete on import). */
    missing: MarketSnapshot[];
    unlisted: SnapshotUnlistedPair[];
};

export type ExchangeSnapshot = {
    cmcId: number;
    name: string;
    slug: string;
    logo: string;
    baseCurrency: ExchangeBaseCurrency;

    registeredOnCmc?: boolean;
};

export type CryptocurrencySnapshot = {
    cmcId: number;
    name: string;
    symbol: string;
    slug: string;
    logo: string;
};

export type MarketSnapshot = {
    exchangeCmcId: number;
    exchangeSlug: string;
    cryptocurrencyCmcId: number;
    exchangeSymbol: string;
    quoteCurrencyId: number;
    tradeEnabled: boolean;

    chainSuspended?: boolean;

    depositEnabled?: boolean;
};

/** Where a snapshot's rows came from. Indodax, Pintu, Mobee and Pluang use their own APIs. */
export type SnapshotSource =
    | "coinmarketcap-public"
    | "indodax-public"
    | "pintu-public"
    | "mobee-public"
    | "pluang-public"
    | "exchange-live-api"
    | "coinmarketcap-public+indodax-public";

/** The full local snapshot written by `--scrape` and read by `--import`. */
export type Snapshot = {
    scrapedAt: string;
    source: SnapshotSource;
    exchanges: ExchangeSnapshot[];
    cryptocurrencies: CryptocurrencySnapshot[];
    markets: MarketSnapshot[];
    /** Exchange-API verification of this snapshot, when `--scrape` ran it. */
    live?: SnapshotLive;
};

export type SnapshotManifest = {
    scrapedAt: string;
    source: SnapshotSource;
    counts: {
        exchanges: number;
        cryptocurrencies: number;
        markets: number;
    };
    live?: SnapshotLive;
};
