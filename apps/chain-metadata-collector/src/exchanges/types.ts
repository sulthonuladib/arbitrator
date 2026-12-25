import type { ExchangeSlug } from "../config";
import type { RawCoinNetwork } from "../types";

export type ExchangeAdapter = {
    slug: ExchangeSlug;
    label: string;
    reportsChains: boolean;
    fetchNetworks(): Promise<RawCoinNetwork[]>;
};

/** Thrown when an adapter needs credentials that were not provided. */
export class MissingCredentialsError extends Error {
    constructor(exchange: string, keys: string) {
        super(`${exchange}: requires ${keys}`);
        this.name = "MissingCredentialsError";
    }
}
