import { sleep } from "bun";

import { EXCHANGE_TARGETS, type ExchangeTarget, QuoteCurrency } from "./config";
import { isTokenizedStock } from "./tokenized-stock";

export const BINANCE_EXCHANGE_INFO_URL =
    "https://api.binance.com/api/v3/exchangeInfo";

export const KUCOIN_SYMBOLS_URL = "https://api.kucoin.com/api/v2/symbols";

export const BYBIT_INSTRUMENTS_URL =
    "https://api.bybit.com/v5/market/instruments-info";

export const MEXC_EXCHANGE_INFO_URL =
    "https://api.mexc.com/api/v3/exchangeInfo";

export const LBANK_CURRENCY_PAIRS_URL =
    "https://api.lbank.info/v2/currencyPairs.do";

export const GATE_CURRENCY_PAIRS_URL =
    "https://api.gateio.ws/api/v4/spot/currency_pairs";

export const OKX_INSTRUMENTS_URL =
    "https://www.okx.com/api/v5/public/instruments";

export const BITGET_SYMBOLS_URL =
    "https://api.bitget.com/api/v2/spot/public/symbols";

export const HTX_SYMBOLS_URL = "https://api.huobi.pro/v1/common/symbols";

export const ASTER_EXCHANGE_INFO_URL =
    "https://sapi.asterdex.com/api/v1/exchangeInfo";

export const REKU_MARKET_URL = "https://api.reku.id/v3/market?mode=otc";

export const TOKOCRYSTO_TRADING_PAIRS_URL =
    "https://www.tokocrypto.com/v1/market/trading-pairs";

/** What a live venue row represents; non-token products are tracked but not researched as new coins. */
export type LivePairKind = "token" | "leveraged" | "stock";

/** One spot pair reported by an exchange's own public API. */
export type LiveExchangePair = {
    /** Exchange-reported ticker, trimmed (case preserved for mixed-case venues). */
    exchangeSymbol: string;
    name?: string;
    quoteCurrencyId: number;
    tradeEnabled: boolean;
    kind: LivePairKind;
};

export type LivePairsFetcher = (
    quoteCurrencyId: number,
) => Promise<LiveExchangePair[]>;

/** A live venue to scan: lister/snapshot slug plus the quote it trades in. */
export type LiveExchangeTarget = {
    slug: string;
    quoteCurrencyId: number;
};

type FetchJsonOptions = {
    timeoutMs?: number;
    headers?: Record<string, string>;
};

const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_ATTEMPTS = 3;
const RETRY_BASE_MS = 500;

function upper(value: string | undefined): string {
    return (value ?? "").trim().toUpperCase();
}

async function fetchJson<T>(
    url: string,
    label: string,
    options: FetchJsonOptions = {},
): Promise<T> {
    const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;

    for (let attempt = 0; ; attempt += 1) {
        let response: Response;

        try {
            response = await fetch(url, {
                headers: {
                    accept: "application/json",
                    ...options.headers,
                },
                signal: AbortSignal.timeout(timeoutMs),
            });
        } catch (cause) {
            if (attempt >= MAX_ATTEMPTS - 1) throw cause;

            await sleep(RETRY_BASE_MS * (attempt + 1));
            continue;
        }

        if (response.ok) {
            // SAFETY: each caller's response type is all-optional and every field is read defensively.
            return (await response.json()) as T;
        }

        const retryable = response.status === 429 || response.status >= 500;

        if (!retryable || attempt >= MAX_ATTEMPTS - 1) {
            throw new Error(`${label} failed: HTTP ${response.status}`);
        }

        await sleep(RETRY_BASE_MS * (attempt + 1));
    }
}

function liveSlugOfTarget(target: ExchangeTarget): string {
    // CMC's exchange page slug for Gate is `gate`; the scrape target uses `gate-io`.
    return target.slug === "gate-io" ? "gate" : target.slug;
}

function quoteOfTarget(target: ExchangeTarget): number {
    if (target.source === "cmc") return target.quoteCurrencyId;

    return QuoteCurrency.IDR;
}

/**
 * Every venue with a live exchange API adapter, keyed by lister/snapshot slug.
 * Indodax is excluded: its own pair list carries CMC ids (with the MATIC/POL
 * alias) and `--indodax` already reconciles it live.
 */
export const LIVE_EXCHANGE_TARGETS: readonly LiveExchangeTarget[] =
    EXCHANGE_TARGETS.filter((target) => target.source !== "indodax").map(
        (target) => ({
            slug: liveSlugOfTarget(target),
            quoteCurrencyId: quoteOfTarget(target),
        }),
    );

/* -------------------------------------------------------------------------- */
/* Raw response shapes + pure parsers                                         */
/* -------------------------------------------------------------------------- */

export type BinanceSymbol = {
    baseAsset?: string;
    quoteAsset?: string;
    status?: string;
    isSpotTradingAllowed?: boolean;
};

export type BinanceExchangeInfo = {
    symbols?: BinanceSymbol[];
};

export function parseBinancePairs(
    body: BinanceExchangeInfo,
    quoteCurrencyId: number,
): LiveExchangePair[] {
    if (quoteCurrencyId !== QuoteCurrency.USDT) return [];

    if (!Array.isArray(body.symbols)) {
        throw new Error("binance exchangeInfo: expected symbols array");
    }

    const pairs: LiveExchangePair[] = [];

    for (const row of body.symbols) {
        if (upper(row.quoteAsset) !== "USDT") continue;

        const exchangeSymbol = upper(row.baseAsset);

        if (!exchangeSymbol) continue;

        pairs.push({
            exchangeSymbol,
            quoteCurrencyId,
            tradeEnabled:
                row.status === "TRADING" && row.isSpotTradingAllowed !== false,
            kind: "token",
        });
    }

    return pairs;
}

/** Aster lists its own trial tickers (`TEST`, `TEST1`) as trading markets. */
const ASTER_TEST_TICKER = /^TEST\d*$/;

/**
 * Tickers whose only CMC match is another coin: the token contract Aster lists
 * is not one of that coin's contracts. Importing them would compare prices of
 * two different coins.
 */
const ASTER_MISMATCHED_TICKERS: ReadonlySet<string> = new Set([
    "PUMPBTC",
    "MAME",
]);

/** Aster answers in Binance's format. */
export function parseAsterPairs(
    body: BinanceExchangeInfo,
    quoteCurrencyId: number,
): LiveExchangePair[] {
    return parseBinancePairs(body, quoteCurrencyId).filter(
        (pair) =>
            !ASTER_TEST_TICKER.test(pair.exchangeSymbol) &&
            !ASTER_MISMATCHED_TICKERS.has(pair.exchangeSymbol),
    );
}

export type KucoinSymbol = {
    baseCurrency?: string;
    quoteCurrency?: string;
    enableTrading?: boolean;
};

export type KucoinSymbolsResponse = {
    code?: string;
    data?: KucoinSymbol[];
};

export function parseKucoinPairs(
    body: KucoinSymbolsResponse,
    quoteCurrencyId: number,
): LiveExchangePair[] {
    if (quoteCurrencyId !== QuoteCurrency.USDT) return [];

    if (body.code && body.code !== "200000") {
        throw new Error(`kucoin symbols error: ${body.code}`);
    }

    if (!Array.isArray(body.data)) {
        throw new Error("kucoin symbols: expected data array");
    }

    const pairs: LiveExchangePair[] = [];

    for (const row of body.data) {
        if (upper(row.quoteCurrency) !== "USDT") continue;

        const exchangeSymbol = upper(row.baseCurrency);

        if (!exchangeSymbol) continue;

        pairs.push({
            exchangeSymbol,
            quoteCurrencyId,
            tradeEnabled: row.enableTrading !== false,
            kind: "token",
        });
    }

    return pairs;
}

export type BybitInstrument = {
    symbol?: string;
    baseCoin?: string;
    quoteCoin?: string;
    status?: string;
    symbolType?: string;
};

export type BybitInstrumentsResponse = {
    retCode?: number;
    retMsg?: string;
    result?: {
        list?: BybitInstrument[];
        nextPageCursor?: string;
    };
};

export function parseBybitInstruments(
    body: BybitInstrumentsResponse,
    quoteCurrencyId: number,
): LiveExchangePair[] {
    if (quoteCurrencyId !== QuoteCurrency.USDT) return [];

    if (body.retCode !== 0) {
        throw new Error(
            `bybit instruments error ${body.retCode ?? "unknown"}: ` +
                `${body.retMsg ?? "unknown"}`,
        );
    }

    const list = body.result?.list;

    if (!Array.isArray(list)) {
        throw new Error("bybit instruments: expected result.list array");
    }

    const pairs: LiveExchangePair[] = [];

    for (const row of list) {
        if (upper(row.quoteCoin) !== "USDT") continue;

        const exchangeSymbol = upper(row.baseCoin);

        if (!exchangeSymbol) continue;

        pairs.push({
            exchangeSymbol,
            quoteCurrencyId,
            tradeEnabled: row.status === "Trading",
            kind:
                row.symbolType === "xstocks" || isTokenizedStock(exchangeSymbol)
                    ? "stock"
                    : "token",
        });
    }

    return pairs;
}

export type MexcSymbol = {
    baseAsset?: string;
    quoteAsset?: string;
    status?: string;
    isSpotTradingAllowed?: boolean;
    fullName?: string;
};

export type MexcExchangeInfo = {
    symbols?: MexcSymbol[];
};

export function parseMexcPairs(
    body: MexcExchangeInfo,
    quoteCurrencyId: number,
): LiveExchangePair[] {
    if (quoteCurrencyId !== QuoteCurrency.USDT) return [];

    if (!Array.isArray(body.symbols)) {
        throw new Error("mexc exchangeInfo: expected symbols array");
    }

    const pairs: LiveExchangePair[] = [];

    for (const row of body.symbols) {
        if (upper(row.quoteAsset) !== "USDT") continue;

        const exchangeSymbol = upper(row.baseAsset);

        if (!exchangeSymbol) continue;

        const name = row.fullName?.trim();

        pairs.push({
            exchangeSymbol,
            quoteCurrencyId,
            tradeEnabled:
                row.status === "1" && row.isSpotTradingAllowed !== false,
            kind: isTokenizedStock(name) ? "stock" : "token",
        });
    }

    return pairs;
}

export type LbankPairsResponse = {
    result?: string;
    data?: string[];
};

export function parseLbankPairs(
    body: LbankPairsResponse,
    quoteCurrencyId: number,
): LiveExchangePair[] {
    if (quoteCurrencyId !== QuoteCurrency.USDT) return [];

    if (!Array.isArray(body.data)) {
        throw new Error("lbank currency pairs: expected data array");
    }

    const pairs: LiveExchangePair[] = [];

    for (const raw of body.data) {
        const parts = raw.trim().split("_");

        if (parts.length !== 2) continue;

        const base = parts[0] ?? "";
        const quote = upper(parts[1]);

        if (quote !== "USDT") continue;

        const exchangeSymbol = upper(base);

        if (!exchangeSymbol) continue;

        pairs.push({
            exchangeSymbol,
            quoteCurrencyId,
            tradeEnabled: true,
            kind: /(3L|3S|5L|5S)$/i.test(exchangeSymbol)
                ? "leveraged"
                : "token",
        });
    }

    return pairs;
}

export type GateCurrencyPair = {
    id?: string;
    base?: string;
    base_name?: string;
    quote?: string;
    trade_status?: string;
};

export type GateCategory = {
    currency?: string;
    category?: string[] | null;
};

export function parseGatePairs(
    body: GateCurrencyPair[],
    quoteCurrencyId: number,
): LiveExchangePair[] {
    if (quoteCurrencyId !== QuoteCurrency.USDT) return [];

    if (!Array.isArray(body)) {
        throw new Error("gate currency pairs: expected array");
    }

    const pairs: LiveExchangePair[] = [];

    for (const row of body) {
        if (upper(row.quote) !== "USDT") continue;

        const exchangeSymbol = upper(row.base);

        if (!exchangeSymbol) continue;

        const name = row.base_name?.trim();

        let kind: LivePairKind = /(3L|3S|5L|5S)$/i.test(exchangeSymbol)
            ? "leveraged"
            : "token";

        if (kind === "token" && isTokenizedStock(name)) kind = "stock";

        const pair: LiveExchangePair = {
            exchangeSymbol,
            quoteCurrencyId,
            tradeEnabled: row.trade_status === "tradable",
            kind,
        };

        if (name) pair.name = name;

        pairs.push(pair);
    }

    return pairs;
}

/** Gate stock tokens are flags in `spot/currencies` (`category` has `stocks`). */
export function applyGateCategories(
    pairs: readonly LiveExchangePair[],
    currencies: readonly GateCategory[],
): LiveExchangePair[] {
    if (!Array.isArray(currencies)) return [...pairs];

    const stockSymbols = new Set<string>();

    for (const currency of currencies) {
        const symbol = upper(currency.currency);
        const categories: readonly string[] = currency.category ?? [];

        if (!symbol) continue;

        if (
            categories.some(
                (category: string) =>
                    category.toLowerCase() === "stocks" ||
                    category.toLowerCase() === "gstocks",
            )
        ) {
            stockSymbols.add(symbol);
        }
    }

    return pairs.map((pair) =>
        pair.kind === "leveraged"
            ? pair
            : {
                  ...pair,
                  kind: stockSymbols.has(pair.exchangeSymbol)
                      ? "stock"
                      : "token",
              },
    );
}

export type OkxInstrument = {
    instId?: string;
    baseCcy?: string;
    quoteCcy?: string;
    state?: string;
    instCategory?: string;
};

export type OkxInstrumentsResponse = {
    code?: string;
    msg?: string;
    data?: OkxInstrument[];
};

export function parseOkxPairs(
    body: OkxInstrumentsResponse,
    quoteCurrencyId: number,
): LiveExchangePair[] {
    if (quoteCurrencyId !== QuoteCurrency.USDT) return [];

    if (body.code && body.code !== "0") {
        throw new Error(`okx instruments error: ${body.msg ?? body.code}`);
    }

    if (!Array.isArray(body.data)) {
        throw new Error("okx instruments: expected data array");
    }

    const pairs: LiveExchangePair[] = [];

    for (const row of body.data) {
        if (upper(row.quoteCcy) !== "USDT") continue;

        const exchangeSymbol = upper(row.baseCcy);

        if (!exchangeSymbol) continue;

        pairs.push({
            exchangeSymbol,
            quoteCurrencyId,
            tradeEnabled: row.state === "live",
            kind: row.instCategory === "3" ? "stock" : "token",
        });
    }

    return pairs;
}

export type BitgetSymbol = {
    symbol?: string;
    baseCoin?: string;
    quoteCoin?: string;
    status?: string;
};

export type BitgetSymbolsResponse = {
    code?: string;
    msg?: string;
    data?: BitgetSymbol[];
};

export function parseBitgetPairs(
    body: BitgetSymbolsResponse,
    quoteCurrencyId: number,
): LiveExchangePair[] {
    if (quoteCurrencyId !== QuoteCurrency.USDT) return [];

    if (body.code && body.code !== "00000") {
        throw new Error(`bitget symbols error: ${body.msg ?? body.code}`);
    }

    if (!Array.isArray(body.data)) {
        throw new Error("bitget symbols: expected data array");
    }

    const pairs: LiveExchangePair[] = [];

    for (const row of body.data) {
        if (upper(row.quoteCoin) !== "USDT") continue;

        const exchangeSymbol = row.baseCoin?.trim() ?? "";

        if (!exchangeSymbol) continue;

        pairs.push({
            exchangeSymbol,
            quoteCurrencyId,
            tradeEnabled: row.status === "online",
            kind:
                /^r[A-Z]/.test(exchangeSymbol) ||
                isTokenizedStock(exchangeSymbol)
                    ? "stock"
                    : "token",
        });
    }

    return pairs;
}

export type HtxSymbol = {
    "base-currency"?: string;
    "quote-currency"?: string;
    state?: string;
    tags?: string;
};

export type HtxSymbolsResponse = {
    status?: string;
    data?: HtxSymbol[];
};

function htxKind(tags: string | undefined): LivePairKind {
    const normalized = (tags ?? "").toLowerCase();

    if (normalized.includes("etp")) return "leveraged";

    if (normalized.includes("stock") || normalized.includes("tradfi")) {
        return "stock";
    }

    return "token";
}

export function parseHtxPairs(
    body: HtxSymbolsResponse,
    quoteCurrencyId: number,
): LiveExchangePair[] {
    if (quoteCurrencyId !== QuoteCurrency.USDT) return [];

    if (body.status && body.status !== "ok") {
        throw new Error(`htx symbols error: ${body.status}`);
    }

    if (!Array.isArray(body.data)) {
        throw new Error("htx symbols: expected data array");
    }

    const pairs: LiveExchangePair[] = [];

    for (const row of body.data) {
        if (upper(row["quote-currency"]) !== "USDT") continue;

        if (row.state === "offline") continue;

        const exchangeSymbol = upper(row["base-currency"]);

        if (!exchangeSymbol) continue;

        const kind = htxKind(row.tags);

        pairs.push({
            exchangeSymbol,
            quoteCurrencyId,
            tradeEnabled: row.state === "online",
            kind:
                kind === "token" && isTokenizedStock(exchangeSymbol)
                    ? "stock"
                    : kind,
        });
    }

    return pairs;
}

export type RekuMarketCoin = {
    n?: string;
    cd?: string;
    /** `1` = listed on Reku, anything else is not tradable. */
    status?: number;
    /** True for Pro Mode (order book); Lightning Mode coins are false. */
    is_pro?: boolean;
    is_lite?: boolean;
};

/**
 * Reku's market list mixes Pro Mode (is_pro, order books) and Lightning Mode
 * (no order book). Only Pro Mode coins can be streamed, so only those are pairs.
 */
export function parseRekuPairs(
    body: RekuMarketCoin[],
    quoteCurrencyId: number,
): LiveExchangePair[] {
    if (quoteCurrencyId !== QuoteCurrency.IDR) return [];

    if (!Array.isArray(body)) {
        throw new Error("reku market: expected array");
    }

    const pairs: LiveExchangePair[] = [];

    for (const row of body) {
        if (row.is_pro !== true) continue;

        const exchangeSymbol = upper(row.cd);

        if (!exchangeSymbol) continue;

        const name = row.n?.trim();

        const pair: LiveExchangePair = {
            exchangeSymbol,
            quoteCurrencyId,
            tradeEnabled: row.status === 1,
            kind: isTokenizedStock(name) ? "stock" : "token",
        };

        if (name) pair.name = name;

        pairs.push(pair);
    }

    return pairs;
}

export type TokocryptoPair = {
    baseAsset?: string;
    name?: string;
    quoteAsset?: string;
};

export type TokocryptoPairsResponse = {
    code?: number;
    msg?: string;
    data?: { list?: TokocryptoPair[] };
};

export function parseTokocryptoPairs(
    body: TokocryptoPairsResponse,
    quoteCurrencyId: number,
): LiveExchangePair[] {
    if (quoteCurrencyId !== QuoteCurrency.IDR) return [];

    if (body.code !== undefined && body.code !== 0) {
        throw new Error(
            `tokocrypto trading pairs error: ${body.msg ?? body.code}`,
        );
    }

    const list = body.data?.list;

    if (!Array.isArray(list)) {
        throw new Error("tokocrypto trading pairs: expected data.list array");
    }

    const pairs: LiveExchangePair[] = [];

    for (const row of list) {
        if (upper(row.quoteAsset) !== "IDR") continue;

        const exchangeSymbol = upper(row.baseAsset);

        if (!exchangeSymbol) continue;

        const name = row.name?.trim();

        const pair: LiveExchangePair = {
            exchangeSymbol,
            quoteCurrencyId,
            tradeEnabled: true,
            kind: isTokenizedStock(name) ? "stock" : "token",
        };

        if (name) pair.name = name;

        pairs.push(pair);
    }

    return pairs;
}

/* -------------------------------------------------------------------------- */
/* Fetchers                                                                   */
/* -------------------------------------------------------------------------- */

async function fetchBinancePairs(
    quoteCurrencyId: number,
): Promise<LiveExchangePair[]> {
    if (quoteCurrencyId !== QuoteCurrency.USDT) return [];

    return parseBinancePairs(
        await fetchJson<BinanceExchangeInfo>(
            BINANCE_EXCHANGE_INFO_URL,
            "binance exchangeInfo",
        ),
        quoteCurrencyId,
    );
}

async function fetchKucoinPairs(
    quoteCurrencyId: number,
): Promise<LiveExchangePair[]> {
    if (quoteCurrencyId !== QuoteCurrency.USDT) return [];

    return parseKucoinPairs(
        await fetchJson<KucoinSymbolsResponse>(
            KUCOIN_SYMBOLS_URL,
            "kucoin symbols",
        ),
        quoteCurrencyId,
    );
}

const BYBIT_PAGE_LIMIT = 1000;
const BYBIT_MAX_PAGES = 20;

async function fetchBybitPairs(
    quoteCurrencyId: number,
): Promise<LiveExchangePair[]> {
    if (quoteCurrencyId !== QuoteCurrency.USDT) return [];

    const pairs: LiveExchangePair[] = [];
    let cursor: string | undefined;

    for (let page = 0; page < BYBIT_MAX_PAGES; page += 1) {
        const url = new URL(BYBIT_INSTRUMENTS_URL);
        url.searchParams.set("category", "spot");
        url.searchParams.set("limit", String(BYBIT_PAGE_LIMIT));

        if (cursor) url.searchParams.set("cursor", cursor);

        const body = await fetchJson<BybitInstrumentsResponse>(
            url.toString(),
            "bybit instruments",
        );

        pairs.push(...parseBybitInstruments(body, quoteCurrencyId));

        const next = body.result?.nextPageCursor?.trim();

        if (!next || next === cursor) break;
        cursor = next;
    }

    return pairs;
}

async function fetchMexcPairs(
    quoteCurrencyId: number,
): Promise<LiveExchangePair[]> {
    if (quoteCurrencyId !== QuoteCurrency.USDT) return [];

    return parseMexcPairs(
        await fetchJson<MexcExchangeInfo>(
            MEXC_EXCHANGE_INFO_URL,
            "mexc exchangeInfo",
        ),
        quoteCurrencyId,
    );
}

async function fetchLbankPairs(
    quoteCurrencyId: number,
): Promise<LiveExchangePair[]> {
    if (quoteCurrencyId !== QuoteCurrency.USDT) return [];

    return parseLbankPairs(
        await fetchJson<LbankPairsResponse>(
            LBANK_CURRENCY_PAIRS_URL,
            "lbank currency pairs",
        ),
        quoteCurrencyId,
    );
}

async function fetchGatePairs(
    quoteCurrencyId: number,
): Promise<LiveExchangePair[]> {
    if (quoteCurrencyId !== QuoteCurrency.USDT) return [];

    const pairs = parseGatePairs(
        await fetchJson<GateCurrencyPair[]>(
            GATE_CURRENCY_PAIRS_URL,
            "gate currency pairs",
        ),
        quoteCurrencyId,
    );

    const categories = await fetchJson<GateCategory[]>(
        "https://api.gateio.ws/api/v4/spot/currencies",
        "gate currencies",
    );

    return applyGateCategories(pairs, categories);
}

async function fetchOkxPairs(
    quoteCurrencyId: number,
): Promise<LiveExchangePair[]> {
    if (quoteCurrencyId !== QuoteCurrency.USDT) return [];

    const url = new URL(OKX_INSTRUMENTS_URL);
    url.searchParams.set("instType", "SPOT");

    return parseOkxPairs(
        await fetchJson<OkxInstrumentsResponse>(
            url.toString(),
            "okx instruments",
        ),
        quoteCurrencyId,
    );
}

async function fetchBitgetPairs(
    quoteCurrencyId: number,
): Promise<LiveExchangePair[]> {
    if (quoteCurrencyId !== QuoteCurrency.USDT) return [];

    return parseBitgetPairs(
        await fetchJson<BitgetSymbolsResponse>(
            BITGET_SYMBOLS_URL,
            "bitget symbols",
        ),
        quoteCurrencyId,
    );
}

async function fetchHtxPairs(
    quoteCurrencyId: number,
): Promise<LiveExchangePair[]> {
    if (quoteCurrencyId !== QuoteCurrency.USDT) return [];

    return parseHtxPairs(
        await fetchJson<HtxSymbolsResponse>(HTX_SYMBOLS_URL, "htx symbols"),
        quoteCurrencyId,
    );
}

async function fetchAsterPairs(
    quoteCurrencyId: number,
): Promise<LiveExchangePair[]> {
    if (quoteCurrencyId !== QuoteCurrency.USDT) return [];

    return parseAsterPairs(
        await fetchJson<BinanceExchangeInfo>(
            ASTER_EXCHANGE_INFO_URL,
            "aster exchangeInfo",
        ),
        quoteCurrencyId,
    );
}

async function fetchRekuPairs(
    quoteCurrencyId: number,
): Promise<LiveExchangePair[]> {
    if (quoteCurrencyId !== QuoteCurrency.IDR) return [];

    // Cloudflare fronts the API: without the site origin it answers 403.
    const body = await fetchJson<RekuMarketCoin[]>(
        REKU_MARKET_URL,
        "reku market",
        {
            headers: {
                origin: "https://reku.id",
                referer: "https://reku.id/",
                "user-agent":
                    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 " +
                    "(KHTML, like Gecko) Chrome/131.0 Safari/537.36",
            },
        },
    );

    return parseRekuPairs(body, quoteCurrencyId);
}

const TOKOCRYSTO_PAGE_LIMIT = 1000;
const TOKOCRYSTO_MAX_PAGES = 20;

async function fetchTokocryptoPairs(
    quoteCurrencyId: number,
): Promise<LiveExchangePair[]> {
    if (quoteCurrencyId !== QuoteCurrency.IDR) return [];

    const pairs: LiveExchangePair[] = [];
    let offset = 0;

    for (let page = 0; page < TOKOCRYSTO_MAX_PAGES; page += 1) {
        const url = new URL(TOKOCRYSTO_TRADING_PAIRS_URL);
        url.searchParams.set("quoteAsset", "IDR");
        url.searchParams.set("offset", String(offset));
        url.searchParams.set("limit", String(TOKOCRYSTO_PAGE_LIMIT));

        const body = await fetchJson<TokocryptoPairsResponse>(
            url.toString(),
            "tokocrypto trading pairs",
        );

        const pagePairs = parseTokocryptoPairs(body, quoteCurrencyId);

        pairs.push(...pagePairs);

        const listLength = body.data?.list?.length ?? 0;

        if (listLength < TOKOCRYSTO_PAGE_LIMIT) break;
        offset += listLength;
    }

    return pairs;
}

const LIVE_FETCHERS: ReadonlyMap<string, LivePairsFetcher> = new Map([
    ["binance", fetchBinancePairs],
    ["kucoin", fetchKucoinPairs],
    ["bybit", fetchBybitPairs],
    ["mexc", fetchMexcPairs],
    ["lbank", fetchLbankPairs],
    ["gate", fetchGatePairs],
    ["okx", fetchOkxPairs],
    ["bitget", fetchBitgetPairs],
    ["htx", fetchHtxPairs],
    ["aster-pro", fetchAsterPairs],
    ["rekeningku-com", fetchRekuPairs],
    ["tokocrypto", fetchTokocryptoPairs],
]);

/** Fetch every spot pair for a venue from the venue's own keyless API. */
export async function fetchLiveExchangePairs(
    slug: string,
    quoteCurrencyId: number,
): Promise<LiveExchangePair[]> {
    const fetcher = LIVE_FETCHERS.get(slug);

    if (!fetcher) {
        throw new Error(`no live exchange adapter for ${slug}`);
    }

    const pairs = await fetcher(quoteCurrencyId);

    if (pairs.length === 0) {
        throw new Error(`${slug}: live API returned no pairs`);
    }

    return pairs;
}
