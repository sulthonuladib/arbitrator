/**
 * Pintu chain metadata.
 *
 * `GET /v2/wallet/supportedCurrencies` is keyless and lists each currency's
 * wallets, i.e. the blockchains it can be sent on. It carries no deposit or
 * withdraw state (so both count as enabled) and no token contract. The wallet
 * `tokenType` (`ERC-20`, `BEP-20`, …) is passed as a resolution hint.
 */

import { PINTU_CURRENCIES_URL } from "../config";
import { fetchJson } from "../http";
import type { RawCoinNetwork } from "../types";
import type { ExchangeAdapter } from "./types";

type PintuWallet = {
    blockchain?: string;
    blockchainName?: string;
    tokenType?: string;
};

type PintuCurrency = {
    currencyGroup?: string;
    wallets?: PintuWallet[];
};

type PintuResponse = {
    code?: string;
    message?: string;
    payload?: PintuCurrency[];
};

export function parsePintu(body: PintuResponse): RawCoinNetwork[] {
    if (body.code && body.code !== "success") {
        throw new Error(
            `Pintu error: ${body.message ?? body.code ?? "request failed"}`,
        );
    }

    const seen = new Set<string>();
    const networks: RawCoinNetwork[] = [];

    for (const currency of body.payload ?? []) {
        const exchangeSymbol = currency.currencyGroup?.trim().toUpperCase();

        if (!exchangeSymbol) continue;

        for (const wallet of currency.wallets ?? []) {
            const label =
                wallet.blockchain?.trim() || wallet.blockchainName?.trim();

            if (!label) continue;

            const key = `${exchangeSymbol}\u0000${label}`;

            if (seen.has(key)) continue;
            seen.add(key);

            networks.push({
                exchangeSymbol,
                network: label,
                networkHint: wallet.tokenType?.trim() || undefined,
                depositEnabled: true,
                withdrawEnabled: true,
            });
        }
    }

    return networks;
}

export const pintuAdapter: ExchangeAdapter = {
    slug: "pintu",
    label: "Pintu",
    reportsChains: true,

    async fetchNetworks(): Promise<RawCoinNetwork[]> {
        const body = await fetchJson<PintuResponse>(PINTU_CURRENCIES_URL);

        return parsePintu(body);
    },
};
