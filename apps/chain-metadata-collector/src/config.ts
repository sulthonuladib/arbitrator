/**
 * Constants and scrape targets for the chain-metadata collector.
 *
 * Unlike `apps/cmc-collector` (which reads CMC's keyless public API), this
 * collector talks to each exchange's *own* API to learn which chains a coin is
 * listed under, and whether withdraw/deposit is enabled on each chain. That is
 * the finer-grained data the arbitrage operator otherwise has to look up by
 * hand on every venue.
 *
 * Adapters live in `src/exchanges/`; each is keyed by the lister `exchange.slug`
 * so an imported snapshot can be matched back to the market rows.
 */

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
    | "pintu"
    | "rekeningku-com"
    | "mobee"
    | "lbank"
    | "tokocrypto"
    | "pluang";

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
    "pintu",
    "rekeningku-com",
    "mobee",
    "lbank",
    "tokocrypto",
    "pluang",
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
    "pintu",
    "rekeningku-com",
    "mobee",
    "lbank",
    "tokocrypto",
    "pluang",
];

/**
 * Alternate spellings accepted on the CLI, mapped to the lister slug. Gate's
 * CMC slug is `gate-io` but lister stores it as `gate`, so both work.
 */
const EXCHANGE_SLUG_ALIASES = new Map<string, ExchangeSlug>([
    ["gate-io", "gate"],
    ["gate.io", "gate"],
    ["reku", "rekeningku-com"],
    ["rekeningku", "rekeningku-com"],
]);

export function isExchangeSlug(value: string): value is ExchangeSlug {
    return ALL_EXCHANGE_SLUGS.some((slug) => slug === value);
}

export function normalizeExchangeSlug(value: string): ExchangeSlug | undefined {
    const key = value.trim().toLowerCase();

    if (isExchangeSlug(key)) return key;

    return EXCHANGE_SLUG_ALIASES.get(key);
}

/**
 * Placeholder chain used when an exchange reports no usable network (Indodax)
 * or reports an empty label. Matches the placeholder `apps/cmc-collector`
 * links fresh markets to, so the two collectors agree on its identity.
 */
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

/** Indodax public pairs. Lists coins only, never their chains. */
export const INDODAX_PAIRS_URL = "https://indodax.com/api/pairs";

/** Indodax Trade API 2.0 signed wallet config; chains + per-chain state. */
export const INDODAX_CURRENCIES_URL =
    "https://api.indodax.com/api/v2/capital/config/getall";

/** Pintu wallet catalogue: blockchains per coin, no state. */
export const PINTU_CURRENCIES_URL =
    "https://api.pintu.co.id/v2/wallet/supportedCurrencies";

/** Reku coin catalogue: coin-level deposit/withdraw flags, no networks. */
export const REKU_COINS_URL = "https://api.reku.id/v2/coins";

/** Mobee public market summary (used for the coin-level fallback). */
export const MOBEE_MARKET_SUMMARY_URL =
    "https://service-v2.mobee.com/v1/market/summary";

/** Mobee Open API currencies endpoint (signed, chains + state). */
export const MOBEE_CURRENCIES_URL = "https://open-api.mobee.com/v1/currencies";

/** LBank public spot pairs; only used to enumerate the assets to query. */
export const LBANK_CURRENCY_PAIRS_URL =
    "https://api.lbank.info/v2/currencyPairs.do";

/** LBank public per-asset chain config (one call per coin). */
export const LBANK_ASSET_CONFIGS_URL =
    "https://api.lbank.info/v2/assetConfigs.do";

/** Tokocrypto public web capital configs (all coins + networks in one call). */
export const TOKOCRYPTO_CONFIGS_URL =
    "https://www.tokocrypto.com/v1/capital/configs";

/** Pluang public send/receive fee catalogue; one row per coin/network. */
export const PLUANG_SEND_FEES_URL =
    "https://financial-content-api.pluang.com/api/v1/crypto-currency/send-fee-list?page=0&size=1000";

/** Pluang public coin catalogue; joins `cryptoCurrencyId` to the ticker. */
export const PLUANG_CRYPTO_INFO_URL =
    "https://api-pluang.pluang.com/api/v4/asset/cryptocurrency/web/cryptoCurrencyInfo";

/* -------------------------------------------------------------------------- */
/* Environment + transport                                                    */
/* -------------------------------------------------------------------------- */

export const MEXC_API_KEY_ENV = "MEXC_API_KEY";
export const MEXC_API_SECRET_ENV = "MEXC_API_SECRET";
export const INDODAX_API_KEY_ENV = "INDODAX_API_KEY";
export const INDODAX_API_SECRET_ENV = "INDODAX_API_SECRET";
export const MOBEE_API_KEY_ENV = "MOBEE_API_KEY";
export const MOBEE_API_SECRET_ENV = "MOBEE_API_SECRET";

export const HTTP_TIMEOUT_MS = 30_000;

export const USER_AGENT =
    "arbitrator-chain-metadata-collector/0.1 (+https://github.com/arbitrator)";

export const SOURCE = "exchange-public-api" as const;
