/**
 * Reku (lister slug `rekeningku-com`) chain metadata.
 *
 * `GET https://api.reku.id/v2/coins` is keyless and reports deposit/withdraw
 * availability per coin, not per network:
 * `enablecreatewallet` = deposit, `enablesendfund` = withdraw. The adapter
 * emits one coin-level row (`network: ""`) so the importer keeps the coin on
 * the `UNMPD` placeholder and applies the flags to its links.
 */

import { REKU_COINS_URL } from "../config";
import { fetchJson } from "../http";
import type { RawCoinNetwork } from "../types";
import type { ExchangeAdapter } from "./types";

/** The API returns 0/1, sometimes as strings, for its boolean flags. */
type RekuFlag = number | string | boolean | null;

type RekuCoin = {
    accountcode?: string;
    enablecreatewallet?: RekuFlag;
    enablesendfund?: RekuFlag;
};

type RekuResponse = {
    result?: RekuCoin[];
    error?: string;
    message?: string;
};

function enabled(value: RekuFlag | undefined): boolean {
    return value === true || value === 1 || value === "1" || value === "true";
}

export function parseReku(body: RekuResponse): RawCoinNetwork[] {
    if (!Array.isArray(body.result)) {
        throw new Error(
            `Reku error: ${body.error ?? body.message ?? "missing result list"}`,
        );
    }

    const seen = new Set<string>();
    const networks: RawCoinNetwork[] = [];

    for (const coin of body.result) {
        const exchangeSymbol = coin.accountcode?.trim().toUpperCase();

        if (!exchangeSymbol || seen.has(exchangeSymbol)) continue;
        seen.add(exchangeSymbol);

        networks.push({
            exchangeSymbol,
            network: "",
            depositEnabled: enabled(coin.enablecreatewallet),
            withdrawEnabled: enabled(coin.enablesendfund),
        });
    }

    return networks;
}

export const rekuAdapter: ExchangeAdapter = {
    slug: "rekeningku-com",
    label: "Reku",
    reportsChains: false,

    async fetchNetworks(): Promise<RawCoinNetwork[]> {
        const body = await fetchJson<RekuResponse>(REKU_COINS_URL);

        return parseReku(body);
    },
};
