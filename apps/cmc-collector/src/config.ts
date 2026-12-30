export const DATA_API_BASE = "https://api.coinmarketcap.com/data-api/v3";

/** Exchange market pairs (keyless). Returns each pair's exchange ticker. */
export const EXCHANGE_MARKET_PAIRS_URL = `${DATA_API_BASE}/exchange/market-pairs/latest`;

/** Full coin id/name/symbol/slug map (keyless), one request for every coin. */
export const COIN_MAP_URL = `${DATA_API_BASE}/map/all`;

/** Indodax's own keyless pair listing (all IDR/USDT markets). */
export const INDODAX_PAIRS_URL = "https://indodax.com/api/pairs";

/** CMC id of the Indodax exchange itself (lister `exchange.cmcId`). */
export const INDODAX_EXCHANGE_CMC_ID = 68;

export const PINTU_SYMBOLS_URL =
    "https://api.pintu.pro/v1/public/get-symbols-reference";

/** Pintu's keyless market catalogue: name, logo and trading state per coin. */
export const PINTU_MARKETS_URL =
    "https://api.pintu.co.id/v3/transaction/market/list?category_type=crypto&limit=1000&logo_format=png";

export const PINTU_CURRENCIES_URL =
    "https://api.pintu.co.id/v2/wallet/supportedCurrencies?logo_format=png";

/** Pintu's public logo. */
export const PINTU_LOGO_URL =
    "https://pintu.co.id/static/images/shared/pintu-logo.svg";

export const PINTU_EXCHANGE_CMC_ID = 42069;

export const MOBEE_MARKET_SUMMARY_URL =
    "https://service-v2.mobee.com/v1/market/summary";

export const MOBEE_COIN_STATS_URL =
    "https://service-v2.mobee.com/v1/modulus/utils/coin-stats";

/** Per-currency flags (tradeEnabled, deposit/withdrawal); the IDR-pair coins filter below. */
export const MOBEE_CURRENCY_SETTINGS_URL =
    "https://api.mobee.com/api/CurrencySettings";

/** Mobee's public logo. */
export const MOBEE_LOGO_URL = "https://mobee.com/favicon.png";

export const MOBEE_EXCHANGE_CMC_ID = 42070;

export const PLUANG_CRYPTO_INFO_URL =
    "https://api-pluang.pluang.com/api/v4/asset/cryptocurrency/web/cryptoCurrencyInfo";

export const PLUANG_LOGO_URL =
    "https://play-lh.googleusercontent.com/0l_mZqNNK73G6MJ7TsTwUlLYderIK5n4b1TFTrwT1HFsrEGEwehfn4hlA462eskgcV4EG6ury-LB-oovQX-p-gs=s512";

export const PLUANG_EXCHANGE_CMC_ID = 42071;

export const QuoteCurrency = {
    USDT: 825,
    IDR: 2794,
} as const;

export type QuoteCurrency = (typeof QuoteCurrency)[keyof typeof QuoteCurrency];

/** Base currency classification used by the lister `exchange` table. */
export type ExchangeBaseCurrency = "usdt" | "idr";

/** Where a target's market pairs come from. */
export type ExchangeSource = "cmc" | "indodax" | "pintu" | "mobee" | "pluang";

export type CmcExchangeTarget = {
    source: "cmc";
    /** CMC exchange slug used to look the exchange up. */
    slug: string;
    /** CMC id of the quote currency to keep. */
    quoteCurrencyId: QuoteCurrency;
    /** Currency the venue quotes in (lister exchange classification). */
    baseCurrency: ExchangeBaseCurrency;
};

export type IndodaxExchangeTarget = {
    source: "indodax";
    slug: "indodax";
    name: string;
    /** CMC id of the exchange row (lister identity for Indodax). */
    exchangeCmcId: number;
    baseCurrency: "idr";
};

export type PintuExchangeTarget = {
    source: "pintu";
    slug: "pintu";
    name: string;
    /** Placeholder lister `exchange.cmcId`; Pintu has no CMC identity. */
    exchangeCmcId: number;
    logo: string;
    baseCurrency: "idr";
};

export type MobeeExchangeTarget = {
    source: "mobee";
    slug: "mobee";
    name: string;
    /** Placeholder lister `exchange.cmcId`; Mobee has no CMC identity. */
    exchangeCmcId: number;
    logo: string;
    baseCurrency: "idr";
};

export type PluangExchangeTarget = {
    source: "pluang";
    slug: "pluang";
    name: string;
    /** Placeholder lister `exchange.cmcId`; Pluang has no CMC identity. */
    exchangeCmcId: number;
    logo: string;
    baseCurrency: "idr";
};

export type ExchangeTarget = CmcExchangeTarget | IndodaxExchangeTarget;

/** The single non-CMC target, reused by the dedicated `--indodax` scan. */
export const INDODAX_TARGET: IndodaxExchangeTarget = {
    source: "indodax",
    slug: "indodax",
    name: "Indodax",
    exchangeCmcId: INDODAX_EXCHANGE_CMC_ID,
    baseCurrency: "idr",
};

/** Pintu Pro, reused by the dedicated `--pintu` scan. */
export const PINTU_TARGET: PintuExchangeTarget = {
    source: "pintu",
    slug: "pintu",
    name: "Pintu",
    exchangeCmcId: PINTU_EXCHANGE_CMC_ID,
    logo: PINTU_LOGO_URL,
    baseCurrency: "idr",
};

/** Mobee, reused by the dedicated `--mobee` scan. */
export const MOBEE_TARGET: MobeeExchangeTarget = {
    source: "mobee",
    slug: "mobee",
    name: "Mobee",
    exchangeCmcId: MOBEE_EXCHANGE_CMC_ID,
    logo: MOBEE_LOGO_URL,
    baseCurrency: "idr",
};

/** Pluang, reused by the dedicated `--pluang` scan. */
export const PLUANG_TARGET: PluangExchangeTarget = {
    source: "pluang",
    slug: "pluang",
    name: "Pluang",
    exchangeCmcId: PLUANG_EXCHANGE_CMC_ID,
    logo: PLUANG_LOGO_URL,
    baseCurrency: "idr",
};

export const EXCHANGE_TARGETS: ExchangeTarget[] = [
    INDODAX_TARGET,
    {
        source: "cmc",
        slug: "rekeningku-com",
        quoteCurrencyId: QuoteCurrency.IDR,
        baseCurrency: "idr",
    },
    {
        source: "cmc",
        slug: "tokocrypto",
        quoteCurrencyId: QuoteCurrency.IDR,
        baseCurrency: "idr",
    },

    {
        source: "cmc",
        slug: "binance",
        quoteCurrencyId: QuoteCurrency.USDT,
        baseCurrency: "usdt",
    },
    {
        source: "cmc",
        slug: "kucoin",
        quoteCurrencyId: QuoteCurrency.USDT,
        baseCurrency: "usdt",
    },
    {
        source: "cmc",
        slug: "bybit",
        quoteCurrencyId: QuoteCurrency.USDT,
        baseCurrency: "usdt",
    },
    {
        source: "cmc",
        slug: "mexc",
        quoteCurrencyId: QuoteCurrency.USDT,
        baseCurrency: "usdt",
    },
    {
        source: "cmc",
        slug: "lbank",
        quoteCurrencyId: QuoteCurrency.USDT,
        baseCurrency: "usdt",
    },
    {
        source: "cmc",
        slug: "gate-io",
        quoteCurrencyId: QuoteCurrency.USDT,
        baseCurrency: "usdt",
    },
    {
        source: "cmc",
        slug: "okx",
        quoteCurrencyId: QuoteCurrency.USDT,
        baseCurrency: "usdt",
    },
    {
        source: "cmc",
        slug: "bitget",
        quoteCurrencyId: QuoteCurrency.USDT,
        baseCurrency: "usdt",
    },
    {
        source: "cmc",
        slug: "htx",
        quoteCurrencyId: QuoteCurrency.USDT,
        baseCurrency: "usdt",
    },
    // Aster, an orderbook DEX; `aster-pro` is its CMC slug.
    {
        source: "cmc",
        slug: "aster-pro",
        quoteCurrencyId: QuoteCurrency.USDT,
        baseCurrency: "usdt",
    },
];

export const MARKET_PAIRS_PAGE_SIZE = 100;
export const MARKET_PAIRS_DELAY_MS = 1_000;

/** `listing_status` passed to the public coin map. */
export const COIN_MAP_LISTING_STATUS = "active";

export const UNMAPPED_CHAIN = {
    name: "Unmapped Chain",
    code: "UNMPD",
} as const;
