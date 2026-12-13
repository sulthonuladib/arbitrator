import { COIN_MAP_LISTING_STATUS, COIN_MAP_URL } from "./config";

/** Canonical CMC identity for a coin, independent of any exchange. */
export type CoinMapEntry = {
    id: number;
    name: string;
    symbol: string;
    slug: string;
};

type CoinMapResponse = {
    data?: {
        cryptoCurrencyMap?: Array<{
            id: number;
            name: string;
            symbol: string;
            slug: string;
        }>;
    };
    status?: {
        error_code?: string;
        error_message?: string;
    };
};

/** Fetch every active coin in the keyless coin map (one request). */
async function fetchCoinMapEntries(): Promise<CoinMapEntry[]> {
    const url = new URL(COIN_MAP_URL);
    url.searchParams.set("listing_status", COIN_MAP_LISTING_STATUS);

    const response = await fetch(url);

    if (!response.ok) {
        throw new Error(`coin map failed: HTTP ${response.status}`);
    }

    // SAFETY: the raw response types are all-optional and every field is read

    // defensively; a body of another shape throws while it is normalized,

    // which fails this scan before anything is imported.

    const body = (await response.json()) as CoinMapResponse;

    if (body.status?.error_code && body.status.error_code !== "0") {
        throw new Error(
            `coin map error: ${body.status.error_message ?? body.status.error_code}`,
        );
    }

    return (body.data?.cryptoCurrencyMap ?? []).map((coin) => ({
        id: coin.id,
        name: coin.name,
        symbol: coin.symbol,
        slug: coin.slug,
    }));
}

/**
 * Fetch the coin map keyed by CMC slug (lower case). Used for venues that
 * publish CMC slugs but no CMC ids (Mobee).
 */
export async function fetchCoinMapBySlug(): Promise<Map<string, CoinMapEntry>> {
    const result = new Map<string, CoinMapEntry>();

    for (const coin of await fetchCoinMapEntries()) {
        result.set(coin.slug.toLowerCase(), coin);
    }

    return result;
}

/**
 * Fetch the keyless coin map once and keep only the requested ids.
 *
 * The map is the canonical source for a coin's `name`/`symbol`/`slug`; the
 * per-exchange ticker comes from the market-pairs response instead.
 */
export async function fetchCoinMap(
    ids: ReadonlySet<number>,
): Promise<Map<number, CoinMapEntry>> {
    const result = new Map<number, CoinMapEntry>();

    for (const coin of await fetchCoinMapEntries()) {
        if (ids.has(coin.id)) result.set(coin.id, coin);
    }

    return result;
}
