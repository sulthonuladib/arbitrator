import type { ExchangeBaseCurrency } from "./config";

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
    | "coinmarketcap-public+indodax-public";

/** The full local snapshot written by `--scrape` and read by `--import`. */
export type Snapshot = {
    scrapedAt: string;
    source: SnapshotSource;
    exchanges: ExchangeSnapshot[];
    cryptocurrencies: CryptocurrencySnapshot[];
    markets: MarketSnapshot[];
};

export type SnapshotManifest = {
    scrapedAt: string;
    source: SnapshotSource;
    counts: {
        exchanges: number;
        cryptocurrencies: number;
        markets: number;
    };
};
