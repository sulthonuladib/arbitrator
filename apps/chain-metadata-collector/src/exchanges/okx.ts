/**
 * OKX chain metadata.
 *
 * The full per-chain state (contract address + deposit/withdraw switches) lives
 * behind the signed `GET /api/v5/asset/currencies` endpoint. Set
 * `OKX_API_KEY`, `OKX_API_SECRET` and `OKX_API_PASSPHRASE` (read-only access
 * is enough) to use it.
 *
 * Without keys, the keyless web endpoint `/v2/asset/withdraw/fee-amount-infos`
 * still publishes the network labels per coin, so the adapter falls back to it
 * (like Mobee/Indodax's public fallbacks). Those labels carry no contract
 * address and no deposit/withdraw switches, so a listed network counts as open
 * in both directions, matching the other venues that publish no state.
 */

import { createHmac } from "node:crypto";

import { env } from "@arbitrator/env-loader";

import { fetchJson } from "../http";
import type { RawCoinNetwork } from "../types";
import type { ExchangeAdapter } from "./types";

const OKX_CURRENCIES_URL = "https://www.okx.com/api/v5/asset/currencies";

/** Keyless web fallback: withdrawal-fee rows list each coin's networks. */
const OKX_FEE_AMOUNT_INFOS_URL =
    "https://www.okx.com/v2/asset/withdraw/fee-amount-infos";

/** requestPath signed over — must include the query string, if any. */
const OKX_CURRENCIES_PATH = "/api/v5/asset/currencies";

type OkxCurrency = {
    ccy?: string;
    name?: string;
    chain?: string;
    ctAddr?: string;
    canDep?: boolean;
    canWd?: boolean;
};

type OkxResponse = {
    code?: string;
    msg?: string;
    data?: OkxCurrency[];
};

type OkxFeeInfo = {
    symbol?: string;
    fullName?: string;
    networkName?: string[];
};

type OkxFeeResponse = {
    code?: string | number;
    msg?: string;
    data?: OkxFeeInfo[];
};

/**
 * Base64 HMAC-SHA256 signature: `timestamp + method + requestPath + body`.
 * GET has no body, so it is omitted from the pre-hash string.
 */
function okxSignature(
    secret: string,
    timestamp: string,
    requestPath: string,
): string {
    return createHmac("sha256", secret)
        .update(`${timestamp}GET${requestPath}`)
        .digest("base64");
}

/**
 * OKX spells each chain as `<ccy>-<chainName>` (e.g. `USDT-ERC20`,
 * `BTC-Bitcoin`). Strip the redundant coin prefix so one network resolves to a
 * single label across coins; keep the label untouched when it has no prefix.
 */
function chainLabel(chain: string, ccy: string): string {
    const prefix = `${ccy}-`;
    const trimmed = chain.trim();

    if (trimmed.toUpperCase().startsWith(prefix.toUpperCase())) {
        return trimmed.slice(prefix.length).trim();
    }

    return trimmed;
}

/**
 * Read the keyless withdrawal-fee catalogue. It has no switches or contracts,
 * so every listed network counts as open (the same convention as Pluang,
 * Pintu and keyless Mobee). `None` networks resolve to the placeholder in
 * `chains.ts`.
 */
export function parseOkxFeeInfos(body: OkxFeeResponse): RawCoinNetwork[] {
    if (body.code !== undefined && String(body.code) !== "0") {
        throw new Error(
            `OKX error: ${body.msg ?? String(body.code ?? "request failed")}`,
        );
    }

    const networks: RawCoinNetwork[] = [];

    for (const coin of body.data ?? []) {
        const exchangeSymbol = coin.symbol?.trim().toUpperCase();

        if (!exchangeSymbol) continue;

        for (const rawLabel of coin.networkName ?? []) {
            const label = rawLabel.trim();

            if (!label) continue;

            networks.push({
                exchangeSymbol,
                coinName: coin.fullName?.trim() || undefined,
                network: label,
                depositEnabled: true,
                withdrawEnabled: true,
            });
        }
    }

    return networks;
}

export const okxAdapter: ExchangeAdapter = {
    slug: "okx",
    label: "OKX",
    reportsChains: true,

    async fetchNetworks(): Promise<RawCoinNetwork[]> {
        const apiKey = env.OKX_API_KEY;
        const apiSecret = env.OKX_API_SECRET;
        const passphrase = env.OKX_API_PASSPHRASE;

        if (!apiKey || !apiSecret || !passphrase) {
            const body = await fetchJson<OkxFeeResponse>(
                OKX_FEE_AMOUNT_INFOS_URL,
            );

            return parseOkxFeeInfos(body);
        }

        const timestamp = new Date().toISOString();

        const body = await fetchJson<OkxResponse>(OKX_CURRENCIES_URL, {
            headers: {
                "OK-ACCESS-KEY": apiKey,
                "OK-ACCESS-SIGN": okxSignature(
                    apiSecret,
                    timestamp,
                    OKX_CURRENCIES_PATH,
                ),
                "OK-ACCESS-TIMESTAMP": timestamp,
                "OK-ACCESS-PASSPHRASE": passphrase,
            },
        });

        if (body.code && body.code !== "0") {
            throw new Error(
                `OKX error: ${body.msg ?? body.code ?? "request failed"}`,
            );
        }

        const networks: RawCoinNetwork[] = [];

        for (const currency of body.data ?? []) {
            const exchangeSymbol = currency.ccy?.trim().toUpperCase();

            if (!exchangeSymbol) continue;

            const rawChain = currency.chain?.trim();

            if (!rawChain) continue;

            const label = chainLabel(rawChain, exchangeSymbol);

            if (!label) continue;

            networks.push({
                exchangeSymbol,
                coinName: currency.name?.trim() || undefined,
                network: label,
                depositEnabled: currency.canDep ?? false,
                withdrawEnabled: currency.canWd ?? false,
                contractAddress: currency.ctAddr?.trim() || undefined,
            });
        }

        return networks;
    },
};
