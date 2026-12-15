/**
 * Indodax chain metadata.
 *
 * Indodax publishes no chain data on its public `/api/pairs` endpoint. The
 * signed Trade API 2.0 `GET /api/v2/capital/config/getall` does expose every
 * coin's `networkList` with `depositEnable`/`withdrawEnable`,
 * `contractAddress` and coin-wide `depositAllEnable`/`withdrawAllEnable`
 * switches. `MAINNET` is the coin's own chain (BTC on Bitcoin), so its label
 * becomes the coin symbol.
 *
 * Set `INDODAX_API_KEY` and `INDODAX_API_SECRET` (read-only is enough) to read
 * chains. Without them the adapter falls back to `api/pairs`, which reports
 * one coin-level row (`network: ""`) using `is_maintenance` and
 * `disable_deposit`; maintenance closes both directions. Those rows resolve to
 * the `UNMPD` placeholder.
 */

import { createHmac } from "node:crypto";

import { env } from "@arbitrator/env-loader";

import {
    INDODAX_API_KEY_ENV,
    INDODAX_API_SECRET_ENV,
    INDODAX_CURRENCIES_URL,
    INDODAX_PAIRS_URL,
} from "../config";
import { fetchJson } from "../http";
import type { RawCoinNetwork } from "../types";
import type { ExchangeAdapter } from "./types";

type IndodaxNetwork = {
    network?: string;
    depositEnable?: boolean;
    withdrawEnable?: boolean;
    contractAddress?: string;
};

type IndodaxCoin = {
    coin?: string;
    depositAllEnable?: boolean;
    withdrawAllEnable?: boolean;
    networkList?: IndodaxNetwork[];
};

type IndodaxV2Error = {
    code?: number | string;
    msg?: string;
    message?: string;
};

type IndodaxPair = {
    traded_currency?: string;
    traded_currency_unit?: string;
    disable_deposit?: boolean;
    is_maintenance?: number;
    is_market_suspended?: number;
};

function apiSecret(): string | undefined {
    return env.INDODAX_API_SECRET ?? env.INDODAX_SECRET_KEY;
}

function hasKeys(): boolean {
    return Boolean(env.INDODAX_API_KEY && apiSecret());
}

/** Indodax signs the raw query string with HMAC-SHA256, hex-encoded. */
function signedQuery(secret: string, query: string): string {
    return createHmac("sha256", secret).update(query).digest("hex");
}

export function parseIndodaxV2(
    body: IndodaxCoin[] | IndodaxV2Error,
): RawCoinNetwork[] {
    if (!Array.isArray(body)) {
        const detail = body.msg ?? body.message ?? "request failed";

        throw new Error(
            `Indodax error${body.code ? ` ${body.code}` : ""}: ${detail}`,
        );
    }

    const networks: RawCoinNetwork[] = [];

    for (const coin of body) {
        const exchangeSymbol = coin.coin?.trim().toUpperCase();

        if (!exchangeSymbol) continue;

        const depositAll = coin.depositAllEnable !== false;
        const withdrawAll = coin.withdrawAllEnable !== false;

        for (const network of coin.networkList ?? []) {
            const label = network.network?.trim();

            if (!label) continue;

            const native = label.toUpperCase() === "MAINNET";

            networks.push({
                exchangeSymbol,
                network: native ? exchangeSymbol : label,
                networkHint: native ? label : undefined,
                depositEnabled: depositAll && (network.depositEnable ?? false),
                withdrawEnabled:
                    withdrawAll && (network.withdrawEnable ?? false),
                contractAddress: network.contractAddress?.trim() || undefined,
            });
        }
    }

    return networks;
}

async function fetchV2Networks(): Promise<RawCoinNetwork[]> {
    const apiKey = env.INDODAX_API_KEY;
    const secret = apiSecret();

    if (!apiKey || !secret) {
        throw new Error("Indodax: missing API credentials");
    }

    const query = `timestamp=${Date.now()}&recvWindow=5000`;

    const body = await fetchJson<IndodaxCoin[] | IndodaxV2Error>(
        `${INDODAX_CURRENCIES_URL}?${query}`,
        {
            headers: {
                "X-APIKEY": apiKey,
                Sign: signedQuery(secret, query),
            },
        },
    );

    return parseIndodaxV2(body);
}

export function parseIndodaxPublic(pairs: IndodaxPair[]): RawCoinNetwork[] {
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

        const maintenance = (pair.is_maintenance ?? 0) !== 0;

        networks.push({
            exchangeSymbol,
            network: "",
            // Maintenance closes both directions, matching the trade API.
            depositEnabled: !maintenance && !(pair.disable_deposit ?? false),
            withdrawEnabled: !maintenance,
        });
    }

    return networks;
}

async function fetchPublicNetworks(): Promise<RawCoinNetwork[]> {
    const pairs = await fetchJson<IndodaxPair[]>(INDODAX_PAIRS_URL);

    return parseIndodaxPublic(pairs);
}

export const indodaxAdapter: ExchangeAdapter = {
    slug: "indodax",
    label: "Indodax",
    reportsChains: true,
    hasChainData: hasKeys,

    async fetchNetworks(): Promise<RawCoinNetwork[]> {
        if (hasKeys()) return await fetchV2Networks();

        return await fetchPublicNetworks();
    },
};

export const INDODAX_CREDENTIAL_ENV = `${INDODAX_API_KEY_ENV} + ${INDODAX_API_SECRET_ENV}`;
