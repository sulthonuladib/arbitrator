/**
 * Pluang chain metadata.
 *
 * `GET financial-content-api.pluang.com/api/v1/crypto-currency/send-fee-list`
 * is keyless and lists the networks each coin can be sent/received on, with
 * withdrawal fees and minimums. It has no deposit/withdraw enable flags, so a
 * listed network counts as open in both directions.
 *
 * The fee rows carry `cryptoCurrencyId` (the same id as `cryptoCurrencyInfo`)
 * and usually `symbol`, but a few rows omit `symbol`; join the catalogue to
 * recover the ticker. Request one page (`size=1000`) because pagination counts
 * network rows, not coins and can split a coin across pages.
 *
 * `api-pluang.pluang.com` rejects browser-like User-Agents with 403 from
 * curl; the collector's own UA is accepted, so no extra UA is set here.
 */

import { PLUANG_CRYPTO_INFO_URL, PLUANG_SEND_FEES_URL } from "../config";
import { fetchJson } from "../http";
import type { RawCoinNetwork } from "../types";
import type { ExchangeAdapter } from "./types";

type PluangFeeNetwork = {
    network?: string;
};

type PluangFeeCoin = {
    cryptoCurrencyId?: number;
    symbol?: string;
    network?: PluangFeeNetwork[];
};

type PluangFeeResponse = {
    statusCode?: number;
    message?: string;
    data?: { content?: PluangFeeCoin[] };
};

type PluangInfoCoin = {
    id?: number;
    symbol?: string;
};

type PluangInfoResponse = {
    statusCode?: number;
    data?: PluangInfoCoin[];
};

export function parsePluangFees(
    body: PluangFeeResponse,
    symbolsById: ReadonlyMap<number, string> = new Map(),
): RawCoinNetwork[] {
    if (body.statusCode !== undefined && body.statusCode !== 200) {
        throw new Error(
            `Pluang send fees: ${body.message ?? `status ${body.statusCode}`}`,
        );
    }

    const seen = new Set<string>();
    const networks: RawCoinNetwork[] = [];

    for (const coin of body.data?.content ?? []) {
        const exchangeSymbol = (
            coin.symbol?.trim() ||
            (coin.cryptoCurrencyId !== undefined
                ? symbolsById.get(coin.cryptoCurrencyId)
                : undefined) ||
            ""
        ).toUpperCase();

        if (!exchangeSymbol) continue;

        for (const network of coin.network ?? []) {
            const label = network.network?.trim();

            if (!label) continue;

            const key = `${exchangeSymbol}\u0000${label}`;

            if (seen.has(key)) continue;
            seen.add(key);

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

export function parsePluangSymbols(
    body: PluangInfoResponse,
): Map<number, string> {
    const symbols = new Map<number, string>();

    if (body.statusCode !== undefined && body.statusCode !== 200) {
        throw new Error(`Pluang crypto info: status ${body.statusCode}`);
    }

    for (const coin of body.data ?? []) {
        if (coin.id === undefined || !coin.symbol?.trim()) continue;

        symbols.set(coin.id, coin.symbol.trim().toUpperCase());
    }

    return symbols;
}

export const pluangAdapter: ExchangeAdapter = {
    slug: "pluang",
    label: "Pluang",
    reportsChains: true,

    async fetchNetworks(): Promise<RawCoinNetwork[]> {
        const headers = {
            origin: "https://trade.pluang.com",
            referer: "https://trade.pluang.com/trade/USDT-IDR",
            "x-platform": "desktop-web",
        };

        const [fees, info] = await Promise.all([
            fetchJson<PluangFeeResponse>(PLUANG_SEND_FEES_URL),
            fetchJson<PluangInfoResponse>(PLUANG_CRYPTO_INFO_URL, {
                headers,
            }),
        ]);

        return parsePluangFees(fees, parsePluangSymbols(info));
    },
};
