/**
 * Scrape targets and shared constants for the CMC collector.
 *
 * Most targets use CoinMarketCap's keyless public `data-api`, which is what
 * exposes the per-exchange market pairs (and therefore each exchange's own
 * ticker for a coin). No Pro API key is required.
 *
 * Some venues are scraped from their own APIs instead:
 *
 * - Indodax: CMC's pair list does not carry the tickers Indodax uses on its
 *   orderbook websocket, so that venue is read from its public
 *   `https://indodax.com/api/pairs` endpoint (see `src/indodax.ts`).
 * - Pintu: not registered on CMC, so its Pro symbol list and coin metadata come
 *   from the keyless web APIs behind `pintu.co.id/pro` (see `src/pintu.ts`).
 * - Mobee: not registered on CMC; its pair list and coin metadata come from the
 *   keyless APIs behind `mobee.com/app/spot-trade` (see `src/mobee.ts`).
 * - Pluang: not registered on CMC; its IDR crypto catalogue comes from the
 *   keyless API behind `trade.pluang.com` (see `src/pluang.ts`).
 *
 * The quote currency is the filter applied to an exchange's market pairs: for
 * Indonesian venues we keep pairs quoted in IDR, for the global venues we keep
 * pairs quoted in USDT. `baseCurrency` is the lister exchange classification
 * (the currency the venue prices its books in).
 */

export const DATA_API_BASE = "https://api.coinmarketcap.com/data-api/v3";

/** Exchange market pairs (keyless). Returns each pair's exchange ticker. */
export const EXCHANGE_MARKET_PAIRS_URL = `${DATA_API_BASE}/exchange/market-pairs/latest`;

/** Full coin id/name/symbol/slug map (keyless), one request for every coin. */
export const COIN_MAP_URL = `${DATA_API_BASE}/map/all`;

/** Indodax's own keyless pair listing (all IDR/USDT markets). */
export const INDODAX_PAIRS_URL = "https://indodax.com/api/pairs";

/** CMC id of the Indodax exchange itself (lister `exchange.cmcId`). */
export const INDODAX_EXCHANGE_CMC_ID = 68;

/**
 * Pintu Pro's keyless symbol reference: every pair the Pro web terminal can
 * trade (IDR only), including tokenized stocks in one list.
 */
export const PINTU_SYMBOLS_URL =
    "https://api.pintu.pro/v1/public/get-symbols-reference";

/** Pintu's keyless market catalogue: name, logo and trading state per coin. */
export const PINTU_MARKETS_URL =
    "https://api.pintu.co.id/v3/transaction/market/list?category_type=crypto&limit=1000&logo_format=png";

/**
 * Pintu's wallet currency catalogue. Used as metadata fallback for Pro-only
 * symbols the market list hides.
 */
export const PINTU_CURRENCIES_URL =
    "https://api.pintu.co.id/v2/wallet/supportedCurrencies?logo_format=png";

/** Pintu's public logo. */
export const PINTU_LOGO_URL =
    "https://pintu.co.id/static/images/shared/pintu-logo.svg";

/**
 * Synthetic lister `exchange.cmcId` for Pintu. It is not registered on CMC;
 * 42069 is the same placeholder the old lister seed used.
 */
export const PINTU_EXCHANGE_CMC_ID = 42069;

/**
 * Mobee's keyless market summary (the spot-trade page's own data): every coin
 * with its quote pairs (`IDR`, `USDT`, `USDC`), grouped by tag. The `All` tag
 * is the full universe.
 */
export const MOBEE_MARKET_SUMMARY_URL =
    "https://service-v2.mobee.com/v1/market/summary";

/**
 * Mobee's keyless per-coin metadata keyed by lower-case ticker. Most rows are
 * sourced from CoinMarketCap and carry the CMC `slug`, which is how Mobee
 * coins get a real CMC id.
 */
export const MOBEE_COIN_STATS_URL =
    "https://service-v2.mobee.com/v1/modulus/utils/coin-stats";

/** Mobee's public logo. */
export const MOBEE_LOGO_URL = "https://mobee.com/favicon.png";

/**
 * Synthetic lister `exchange.cmcId` for Mobee. It is not registered on CMC;
 * the id sits next to Pintu's placeholder.
 */
export const MOBEE_EXCHANGE_CMC_ID = 42070;

/**
 * Pluang's keyless crypto catalogue: every IDR market with its own ticker, an
 * icon and `exchangeSymbols.coinmarket` (a CMC slug), in one request. Requires
 * the web terminal's `origin`/`referer` headers, nothing else.
 */
export const PLUANG_CRYPTO_INFO_URL =
    "https://api-pluang.pluang.com/api/v4/asset/cryptocurrency/web/cryptoCurrencyInfo";

/**
 * Pluang's app icon from its Google Play listing: the square "P" mark at
 * 512x512 (`=s512`; Play serves no larger). The site itself only has a 16x16
 * favicon, a 180x180 touch icon and a wide 269x80 wordmark.
 */
export const PLUANG_LOGO_URL =
    "https://play-lh.googleusercontent.com/0l_mZqNNK73G6MJ7TsTwUlLYderIK5n4b1TFTrwT1HFsrEGEwehfn4hlA462eskgcV4EG6ury-LB-oovQX-p-gs=s512";

/**
 * Synthetic lister `exchange.cmcId` for Pluang. It is not registered on CMC;
 * the id follows Pintu (42069) and Mobee (42070) and was unused.
 */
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

/**
 * Indodax is scraped from its own public API because CMC's `baseSymbol` is not
 * the ticker Indodax uses on its websocket (e.g. CMC says `THRESHOLD`, Indodax
 * subscribes with `thresholdidr` while displaying `T`).
 */
export type IndodaxExchangeTarget = {
    source: "indodax";
    slug: "indodax";
    name: string;
    /** CMC id of the exchange row (lister identity for Indodax). */
    exchangeCmcId: number;
    baseCurrency: "idr";
};

/**
 * Pintu is not on CMC. Its `--pintu` scan resolves the Pro symbol list against
 * lister coins by ticker instead of reading CMC market pairs, so it is not part
 * of `EXCHANGE_TARGETS` (the generic `scrape`/`import` path has no resolver).
 */
export type PintuExchangeTarget = {
    source: "pintu";
    slug: "pintu";
    name: string;
    /** Placeholder lister `exchange.cmcId`; Pintu has no CMC identity. */
    exchangeCmcId: number;
    logo: string;
    baseCurrency: "idr";
};

/**
 * Mobee is not on CMC either, but its coin metadata carries CMC slugs. Like
 * Pintu it is scanned by a dedicated `--mobee` command, not `EXCHANGE_TARGETS`.
 */
export type MobeeExchangeTarget = {
    source: "mobee";
    slug: "mobee";
    name: string;
    /** Placeholder lister `exchange.cmcId`; Mobee has no CMC identity. */
    exchangeCmcId: number;
    logo: string;
    baseCurrency: "idr";
};

/**
 * Pluang is not on CMC. Its catalogue carries a CMC slug per coin, so the
 * dedicated `--pluang` scan resolves most coins to real CMC ids and only falls
 * back to ticker matching and synthetic ids for the rest.
 */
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
        // Tokocrypto (CMC id 710) carries IDR pairs under the same tickers the
        // exchange streams with. CMC's list lags the venue by a couple of
        // pairs (ZIL, USDC as of 2025-12).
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
];

export const MARKET_PAIRS_PAGE_SIZE = 100;
export const MARKET_PAIRS_DELAY_MS = 1_000;

/** `listing_status` passed to the public coin map. */
export const COIN_MAP_LISTING_STATUS = "active";

/**
 * Placeholder chain the importer links fresh markets to when no real chain is
 * known yet, so every market starts with a withdraw/deposit edge.
 */
export const UNMAPPED_CHAIN = {
    name: "Unmapped Chain",
    code: "UNMPD",
} as const;
