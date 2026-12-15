import type { ExchangeSlug } from "../config";
import type { RawCoinNetwork } from "../types";

/**
 * Extra inputs the scrape layer can offer an adapter. Best-effort: only the
 * venues that need it use it, and an empty context falls back to the exchange's
 * own list.
 */
export type FetchContext = {
    /**
     * The exchange symbols lister already tracks for this venue. LBank's spot
     * pair list omits some wallet assets (`COSTON`, `GMTO`, `MANCER`, …), but
     * `assetConfigs.do` still has their chains; seeding with these lets the
     * adapter query them too.
     */
    listedSymbols?: string[];
};

/**
 * A per-exchange crawler for coin → chain metadata.
 *
 * `reportsChains` is false for venues whose public API only lists tradable
 * coins (Indodax). Those adapters still emit one entry per coin but with an
 * empty network; the scrape marks them `unknown` and the importer keeps them on
 * the `UNMPD` placeholder chain.
 */
export type ExchangeAdapter = {
    slug: ExchangeSlug;
    label: string;
    reportsChains: boolean;
    /**
     * Optional runtime override for keyed venues whose public fallback reports
     * less than the signed API (Indodax: chains with a key, coin-level flags
     * without one).
     */
    hasChainData?: () => boolean;
    fetchNetworks(context?: FetchContext): Promise<RawCoinNetwork[]>;
};

/** Thrown when an adapter needs credentials that were not provided. */
export class MissingCredentialsError extends Error {
    constructor(exchange: string, keys: string) {
        super(`${exchange}: requires ${keys}`);
        this.name = "MissingCredentialsError";
    }
}
