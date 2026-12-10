/**
 * Shared identity resolution for venues that are not registered on
 * CoinMarketCap.
 *
 * Such a venue publishes tickers, sometimes a CMC slug, but never a CMC id.
 * The same four-step ladder resolves every one of them, in this order:
 *
 * 1. the CMC slug the venue carries, looked up in the active coin map (this is
 *    the only step that can beat a ticker that differs from CMC's, e.g. Mobee
 *    `NVDAX` is CMC `NVDAON`);
 * 2. an explicit manual alias (a reviewed exception, never a guess);
 * 3. exactly one lister coin with the same ticker;
 * 4. a stable synthetic id from the reserved range (`pintu.ts` allocator, so a
 *    ticker another non-CMC venue already created resolves in step 3 instead).
 *
 * Two lister candidates, a second coin landing on an id already taken, or a
 * ticker in the manual `distinct` list (same ticker, different coin) is a
 * conflict: it is reported and skipped, never guessed.
 */

/** A lister coin as returned by `GET /cryptocurrency?limit=-1`. */
export type ResolverDbCoin = {
    cmcId: number;
    symbol: string;
    name: string;
    slug: string;
};

/** A canonical CMC identity from the keyless coin map. */
export type ResolverCoinMapEntry = {
    id: number;
    name: string;
    symbol: string;
    slug: string;
};

/** A venue coin, before resolution: a ticker and an optional CMC slug. */
export type ResolvableCoin = {
    symbol: string;
    cmcSlug?: string;
};

export type ResolutionSource = "cmc" | "db" | "alias" | "synthetic";

export type ResolvedCoin<
    C extends ResolvableCoin,
    D extends ResolverDbCoin,
    M extends ResolverCoinMapEntry,
> = {
    coin: C;
    cmcId: number;
    source: ResolutionSource;
    /** The lister row when the id was already known; absent for synthetic ids. */
    dbCoin?: D;
    /** The CMC coin map entry when the id came from a published slug. */
    cmc?: M;
};

export type ResolutionConflict<D extends ResolverDbCoin> = {
    symbol: string;
    candidates: D[];
};

export type Resolution<
    C extends ResolvableCoin,
    D extends ResolverDbCoin,
    M extends ResolverCoinMapEntry,
> = {
    resolved: ResolvedCoin<C, D, M>[];
    conflicts: Array<ResolutionConflict<D>>;
};

export type ResolveInput<
    C extends ResolvableCoin,
    D extends ResolverDbCoin,
    M extends ResolverCoinMapEntry,
> = {
    coins: readonly C[];
    /** Active CMC coin map keyed by lower-case slug. */
    coinMapBySlug: ReadonlyMap<string, M>;
    dbCoins: readonly D[];
    /** Manual disambiguations, keyed by upper-case venue ticker. */
    aliases?: ReadonlyMap<string, number>;
    /** Venue tickers that are a *different* coin from the lister namesake. */
    distinct?: ReadonlySet<string>;
};

const upper = (value: string | undefined): string =>
    (value ?? "").trim().toUpperCase();

/**
 * Resolve venue coins to CMC ids by slug, alias, unique ticker, or a synthetic
 * id. Slug-resolved coins are placed first so a ticker fallback can never take
 * their id.
 */
export function resolveCoins<
    C extends ResolvableCoin,
    D extends ResolverDbCoin,
    M extends ResolverCoinMapEntry,
>(input: ResolveInput<C, D, M>): Resolution<C, D, M> {
    const aliases = input.aliases ?? new Map<string, number>();
    const distinct = input.distinct ?? new Set<string>();

    const bySymbol = new Map<string, D[]>();
    for (const coin of input.dbCoins) {
        const symbol = upper(coin.symbol);
        if (!symbol) continue;
        const bucket = bySymbol.get(symbol) ?? [];
        bucket.push(coin);
        bySymbol.set(symbol, bucket);
    }
    const byCmcId = new Map(input.dbCoins.map((coin) => [coin.cmcId, coin]));
    const used = new Set(input.dbCoins.map((coin) => coin.cmcId));
    for (const coin of input.coinMapBySlug.values()) used.add(coin.id);
    const normalizedAliases = new Map(
        [...aliases].map(([symbol, cmcId]) => [upper(symbol), cmcId]),
    );

    const seen = new Set<number>();
    const resolved: Array<ResolvedCoin<C, D, M>> = [];
    const conflicts: Array<ResolutionConflict<D>> = [];

    const ordered = [...input.coins].sort(
        (a, b) =>
            Number(!a.cmcSlug) - Number(!b.cmcSlug) ||
            a.symbol.localeCompare(b.symbol),
    );

    for (const coin of ordered) {
        const symbol = upper(coin.symbol);
        const cmc = coin.cmcSlug
            ? input.coinMapBySlug.get(coin.cmcSlug.trim().toLowerCase())
            : undefined;
        const alias = normalizedAliases.get(symbol);
        // A known-different coin never borrows the lister coin's identity.
        const candidates = distinct.has(symbol)
            ? []
            : (bySymbol.get(symbol) ?? []);

        let cmcId: number;
        let source: ResolutionSource;

        if (cmc) {
            cmcId = cmc.id;
            source = "cmc";
        } else if (alias !== undefined) {
            cmcId = alias;
            source = "alias";
        } else if (candidates.length === 1) {
            cmcId = candidates[0]!.cmcId;
            source = "db";
        } else if (candidates.length > 1) {
            conflicts.push({ symbol, candidates });
            continue;
        } else {
            cmcId = allocateSyntheticCmcId(symbol, used);
            used.add(cmcId);
            source = "synthetic";
        }

        if (seen.has(cmcId)) {
            const existing = byCmcId.get(cmcId);
            conflicts.push({ symbol, candidates: existing ? [existing] : [] });
            continue;
        }
        seen.add(cmcId);

        const dbCoin = byCmcId.get(cmcId);
        resolved.push({
            coin: { ...coin, symbol },
            cmcId,
            source,
            ...(dbCoin ? { dbCoin } : {}),
            ...(cmc ? { cmc } : {}),
        });
    }

    resolved.sort((a, b) => a.coin.symbol.localeCompare(b.coin.symbol));
    return { resolved, conflicts };
}

/**
 * Reserved CMC-id range for coins that only exist on a non-CMC venue. Starting
 * at 1999 would collide with real CMC ids (2010 is ADA, 2011 is XTZ), so the
 * range is the 1,999,000–2,998,999 block instead: clearly synthetic, far above
 * every real id, and still inside a 32-bit Postgres integer.
 */
export const SYNTHETIC_CMC_ID_START = 1_999_000;
export const SYNTHETIC_CMC_ID_RANGE = 1_000_000;

/** FNV-1a, used only to make synthetic ids stable across runs. */
function fnv1a32(value: string): number {
    let hash = 0x811c9dc5;

    for (const character of value) {
        hash ^= character.codePointAt(0) ?? 0;
        hash = Math.imul(hash, 0x01000193);
    }

    return hash >>> 0;
}

/**
 * Pick a stable synthetic id for `symbol`, skipping ids already used in lister.
 * The same symbol yields the same id on every run unless it collides with a
 * real coin, so repeat scans do not create duplicate cryptocurrency rows.
 */
export function allocateSyntheticCmcId(
    symbol: string,
    used: ReadonlySet<number>,
): number {
    const key = symbol.trim().toUpperCase();

    for (let probe = 0; probe < SYNTHETIC_CMC_ID_RANGE; probe += 1) {
        const id =
            SYNTHETIC_CMC_ID_START +
            ((fnv1a32(key) + probe) % SYNTHETIC_CMC_ID_RANGE);

        if (!used.has(id)) return id;
    }

    throw new Error(`no free synthetic CMC id left for ${key}`);
}
