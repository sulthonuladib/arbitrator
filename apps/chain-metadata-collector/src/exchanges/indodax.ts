import { INDODAX_PAIRS_URL } from "../config";
import { fetchJson } from "../http";
import type { RawCoinNetwork } from "../types";
import type { ExchangeAdapter } from "./types";

type IndodaxPair = {
    traded_currency?: string;
    traded_currency_unit?: string;
    disable_deposit?: boolean;
    is_maintenance?: number;
    is_market_suspended?: number;
};

export const indodaxAdapter: ExchangeAdapter = {
    slug: "indodax",
    label: "Indodax",
    reportsChains: false,

    async fetchNetworks(): Promise<RawCoinNetwork[]> {
        const pairs = await fetchJson<IndodaxPair[]>(INDODAX_PAIRS_URL);
        const seen = new Set<string>();
        const networks: RawCoinNetwork[] = [];

        for (const pair of pairs) {
            const exchangeSymbol = (
                pair.traded_currency_unit ??
                pair.traded_currency ??
                ""
            )
                .trim()
                .toUpperCase();

            if (!exchangeSymbol || seen.has(exchangeSymbol)) continue;
            seen.add(exchangeSymbol);

            networks.push({
                exchangeSymbol,
                network: "",
                depositEnabled: !(pair.disable_deposit ?? false),
                // Indodax does not report per-network withdraw state.
                withdrawEnabled: true,
            });
        }

        return networks;
    },
};
