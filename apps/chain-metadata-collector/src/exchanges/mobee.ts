/**
 * Mobee chain metadata.
 *
 * `GET https://open-api.mobee.com/v1/currencies` is the documented Open API
 * endpoint: one row per coin with its `networks[]` ({ id, name, explorer_url,
 * withdrawal_fee }). It needs an API key (created in the Mobee mobile app)
 * and an HMAC-SHA256 request signature over
 * `METHOD\nPATH\nTIMESTAMP` (base64), sent with `X-API-Key`,
 * `X-Request-Timestamp` (unix seconds) and `X-Request-Signature`. The
 * documented schema has no deposit/withdraw flags, so listed networks count
 * as open in both directions.
 *
 * Without `MOBEE_API_KEY`/`MOBEE_API_SECRET` the adapter falls back to the
 * keyless public market summary and emits coin-level rows (`network: ""`) for
 * IDR-listed coins; those stay on the `UNMPD` placeholder.
 */

import { createHmac } from "node:crypto";

import { env } from "@arbitrator/env-loader";

import {
    MOBEE_API_KEY_ENV,
    MOBEE_API_SECRET_ENV,
    MOBEE_CURRENCIES_URL,
    MOBEE_MARKET_SUMMARY_URL,
} from "../config";
import { fetchJson } from "../http";
import type { RawCoinNetwork } from "../types";
import type { ExchangeAdapter } from "./types";

type MobeeNetwork = {
    id?: number;
    name?: string;
    explorer_url?: string;
    withdrawal_fee?: string;
};

type MobeeCurrency = {
    symbol?: string;
    name?: string;
    networks?: MobeeNetwork[];
};

type MobeeResponse = {
    data?: MobeeCurrency[];
    error?: string;
    message?: string;
};

type MobeeSummaryCoin = {
    exchange_ticker?: string;
    market_summary?: Array<{ pair_ticker?: string }>;
};

type MobeeSummaryResponse = {
    is_success?: boolean;
    data?: Array<{ tag_name?: string; coins?: MobeeSummaryCoin[] }>;
};

function hasKeys(): boolean {
    return Boolean(env.MOBEE_API_KEY && env.MOBEE_API_SECRET);
}

/** `base64(HMAC_SHA256(secret, "GET\n/v1/currencies\n<timestamp>"))`. */
function mobeeSignature(secret: string, timestamp: string): string {
    return createHmac("sha256", secret)
        .update(`GET\n/v1/currencies\n${timestamp}`)
        .digest("base64");
}

export function parseMobeeCurrencies(body: MobeeResponse): RawCoinNetwork[] {
    if (body.error) {
        throw new Error(`Mobee error: ${body.message ?? body.error}`);
    }

    const networks: RawCoinNetwork[] = [];

    for (const currency of body.data ?? []) {
        const exchangeSymbol = currency.symbol?.trim().toUpperCase();

        if (!exchangeSymbol) continue;

        for (const network of currency.networks ?? []) {
            const label = network.name?.trim();

            if (!label) continue;

            networks.push({
                exchangeSymbol,
                network: label,
                depositEnabled: true,
                withdrawEnabled: true,
            });
        }
    }

    return networks;
}

export function parseMobeeSummary(
    body: MobeeSummaryResponse,
): RawCoinNetwork[] {
    const all = body.data?.find((tag) => tag.tag_name === "All")?.coins;

    if (!Array.isArray(all)) {
        throw new Error("Mobee market summary: expected an `All` tag");
    }

    const seen = new Set<string>();
    const networks: RawCoinNetwork[] = [];

    for (const coin of all) {
        const exchangeSymbol = coin.exchange_ticker?.trim().toUpperCase();

        if (!exchangeSymbol || seen.has(exchangeSymbol)) continue;

        const hasIdr = (coin.market_summary ?? []).some(
            (pair) => pair.pair_ticker?.trim().toUpperCase() === "IDR",
        );

        if (!hasIdr) continue;

        seen.add(exchangeSymbol);
        networks.push({
            exchangeSymbol,
            network: "",
            depositEnabled: true,
            withdrawEnabled: true,
        });
    }

    return networks;
}

async function fetchKeyedNetworks(): Promise<RawCoinNetwork[]> {
    const apiKey = env.MOBEE_API_KEY;
    const apiSecret = env.MOBEE_API_SECRET;

    if (!apiKey || !apiSecret) {
        throw new Error("Mobee: missing API credentials");
    }

    const timestamp = Math.floor(Date.now() / 1_000).toString();

    const body = await fetchJson<MobeeResponse>(MOBEE_CURRENCIES_URL, {
        headers: {
            "X-API-Key": apiKey,
            "X-Request-Timestamp": timestamp,
            "X-Request-Signature": mobeeSignature(apiSecret, timestamp),
        },
    });

    return parseMobeeCurrencies(body);
}

async function fetchPublicNetworks(): Promise<RawCoinNetwork[]> {
    const body = await fetchJson<MobeeSummaryResponse>(
        MOBEE_MARKET_SUMMARY_URL,
    );

    return parseMobeeSummary(body);
}

export const mobeeAdapter: ExchangeAdapter = {
    slug: "mobee",
    label: "Mobee",
    reportsChains: true,
    hasChainData: hasKeys,

    async fetchNetworks(): Promise<RawCoinNetwork[]> {
        if (hasKeys()) return await fetchKeyedNetworks();

        return await fetchPublicNetworks();
    },
};

export const MOBEE_CREDENTIAL_ENV = `${MOBEE_API_KEY_ENV} + ${MOBEE_API_SECRET_ENV}`;
