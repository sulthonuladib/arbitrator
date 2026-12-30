/** lister `exchange.slug` values this collector knows how to crawl. */
export type ExchangeSlug =
    | "binance"
    | "gate"
    | "kucoin"
    | "okx"
    | "bybit"
    | "bitget"
    | "mexc"
    | "indodax"
    | "aster-pro";

/** Adapters crawled by default, in a stable order. */
export const DEFAULT_EXCHANGES: ExchangeSlug[] = [
    "binance",
    "gate",
    "kucoin",
    "okx",
    "bybit",
    "bitget",
    "mexc",
    "indodax",
    "aster-pro",
];

export const ALL_EXCHANGE_SLUGS: ExchangeSlug[] = [
    "binance",
    "gate",
    "kucoin",
    "okx",
    "bybit",
    "bitget",
    "mexc",
    "indodax",
    "aster-pro",
];

const EXCHANGE_SLUG_ALIASES = new Map<string, ExchangeSlug>([
    ["gate-io", "gate"],
    ["gate.io", "gate"],
    ["aster", "aster-pro"],
]);

export function isExchangeSlug(value: string): value is ExchangeSlug {
    return ALL_EXCHANGE_SLUGS.some((slug) => slug === value);
}

export function normalizeExchangeSlug(value: string): ExchangeSlug | undefined {
    const key = value.trim().toLowerCase();

    if (isExchangeSlug(key)) return key;

    return EXCHANGE_SLUG_ALIASES.get(key);
}

export const UNMAPPED_CHAIN = {
    name: "Unmapped Chain",
    code: "UNMPD",
} as const;

/* -------------------------------------------------------------------------- */
/* Exchange endpoints                                                         */
/* -------------------------------------------------------------------------- */

/** Binance's keyless web asset endpoint; returns every coin's `networkList`. */
export const BINANCE_NETWORK_URL =
    "https://www.binance.com/bapi/capital/v1/public/capital/getNetworkCoinAll";

/** Gate.io spot currency catalog, including each currency's `chains`. */
export const GATE_CURRENCIES_URL =
    "https://api.gateio.ws/api/v4/spot/currencies";

/** KuCoin currency catalog (keyless), each currency carries `chains`. */
export const KUCOIN_CURRENCIES_URL = "https://api.kucoin.com/api/v3/currencies";

/** MEXC wallet config — signed request; requires an API key pair. */
export const MEXC_WALLET_CONFIG_URL =
    "https://api.mexc.com/api/v3/capital/config/getall";

/** Aster's keyless deposit/withdraw asset lists (`/<direction>/assets`). */
export const ASTER_ASSETS_URL =
    "https://www.asterdex.com/bapi/futures/v1/public/future/aster";

/** Indodax public pairs. Lists coins only, never their chains. */
export const INDODAX_PAIRS_URL = "https://indodax.com/api/pairs";

/* -------------------------------------------------------------------------- */
/* Environment + transport                                                    */
/* -------------------------------------------------------------------------- */

export const MEXC_API_KEY_ENV = "MEXC_API_KEY";
export const MEXC_API_SECRET_ENV = "MEXC_API_SECRET";

export const HTTP_TIMEOUT_MS = 30_000;

export const USER_AGENT =
    "arbitrator-chain-metadata-collector/0.1 (+https://github.com/arbitrator)";

export const SOURCE = "exchange-public-api" as const;
