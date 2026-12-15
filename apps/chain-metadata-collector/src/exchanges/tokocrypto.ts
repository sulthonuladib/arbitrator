/**
 * Tokocrypto chain metadata.
 *
 * The public web endpoint `GET /v1/capital/configs` returns every asset with
 * its `networks[]`: network code (identical to Binance's: `BSC`, `ETH`,
 * `SOL`, `BASE`, `ARBITRUM`, …), display name and per-network
 * `depositEnable`/`withdrawEnable` flags (0/1). It is keyless and needs no
 * signature; it is not part of the documented `/open/v1` API, so treat it as
 * a web API that could change.
 *
 * Tokocrypto publishes no token contract addresses, but every `(asset,
 * network)` pair it lists also exists on Binance with the same network code.
 * We join Binance's keyless `getNetworkCoinAll` for the contract address on a
 * best-effort basis; Tokocrypto's own flags always win.
 */

import { TOKOCRYPTO_CONFIGS_URL } from "../config";
import { fetchJson, formatError } from "../http";
import type { RawCoinNetwork } from "../types";
import { binanceAdapter } from "./binance";
import type { ExchangeAdapter } from "./types";

type TokoFlag = boolean | number | string | null | undefined;

type TokoNetwork = {
    asset?: string;
    network?: string;
    networkName?: string;
    depositEnable?: TokoFlag;
    withdrawEnable?: TokoFlag;
};

type TokoAsset = {
    asset?: string;
    legalMoney?: TokoFlag;
    networks?: TokoNetwork[];
};

type TokoResponse = {
    code?: number;
    msg?: string;
    data?: { list?: TokoAsset[] };
};

function enabled(value: TokoFlag): boolean {
    return value === true || value === 1 || value === "1" || value === "true";
}

export function parseTokocrypto(
    body: TokoResponse,
    contracts: ReadonlyMap<string, string> = new Map(),
): RawCoinNetwork[] {
    if (body.code !== undefined && body.code !== 0) {
        throw new Error(`Tokocrypto error: ${body.msg ?? `code ${body.code}`}`);
    }

    const networks: RawCoinNetwork[] = [];

    for (const asset of body.data?.list ?? []) {
        const exchangeSymbol = asset.asset?.trim().toUpperCase();

        if (!exchangeSymbol) continue;

        if (enabled(asset.legalMoney)) continue;

        for (const network of asset.networks ?? []) {
            const label =
                network.network?.trim() || network.networkName?.trim();

            if (!label) continue;

            const hint = network.networkName?.trim();

            networks.push({
                exchangeSymbol,
                network: label,
                networkHint: hint && hint !== label ? hint : undefined,
                depositEnabled: enabled(network.depositEnable),
                withdrawEnabled: enabled(network.withdrawEnable),
                contractAddress: contracts.get(
                    `${exchangeSymbol}|${label.toUpperCase()}`,
                ),
            });
        }
    }

    return networks;
}

async function binanceContracts(): Promise<Map<string, string>> {
    try {
        const rows = await binanceAdapter.fetchNetworks();
        const map = new Map<string, string>();

        for (const row of rows) {
            if (!row.contractAddress) continue;

            const key = `${row.exchangeSymbol.toUpperCase()}|${row.network.toUpperCase()}`;

            if (!map.has(key)) map.set(key, row.contractAddress);
        }

        return map;
    } catch (error) {
        console.warn(
            `Tokocrypto: contract enrichment skipped (${formatError(error)})`,
        );

        return new Map();
    }
}

export const tokocryptoAdapter: ExchangeAdapter = {
    slug: "tokocrypto",
    label: "Tokocrypto",
    reportsChains: true,

    async fetchNetworks(): Promise<RawCoinNetwork[]> {
        const [body, contracts] = await Promise.all([
            fetchJson<TokoResponse>(TOKOCRYPTO_CONFIGS_URL),
            binanceContracts(),
        ]);

        return parseTokocrypto(body, contracts);
    },
};
