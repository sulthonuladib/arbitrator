/**
 * LBank chain metadata.
 *
 * LBank has no bulk chain-config endpoint: `currencyPairs.do` enumerates the
 * tradable base assets, then `assetConfigs.do?assetCode=<code>` returns that
 * asset's chains with `chainName`, `canDeposit`, `canDraw` (withdraw),
 * `hasMemo` and `contractInfo`. Both endpoints are public and keyless.
 *
 * The docs allow 200 requests per 10 seconds; assets are queried in batches
 * of 10 with a 500 ms pause between batches (≈20 req/s). Unknown/delisted
 * assets return `error_code 10701` and are skipped.
 */

import { LBANK_ASSET_CONFIGS_URL, LBANK_CURRENCY_PAIRS_URL } from "../config";
import { fetchJson } from "../http";
import type { RawCoinNetwork } from "../types";
import type { ExchangeAdapter, FetchContext } from "./types";

type LbankFlag = boolean | number | string | null | undefined;

type LbankAssetConfig = {
    assetCode?: string;
    chainName?: string;
    canDraw?: LbankFlag;
    canDeposit?: LbankFlag;
    contractInfo?: string | null;
};

type LbankConfigsResponse = {
    result?: string | boolean;
    error_code?: number;
    msg?: string;
    data?: LbankAssetConfig[];
};

type LbankPairsResponse = {
    result?: string | boolean;
    error_code?: number;
    msg?: string;
    data?: string[];
};

/** LBank allows 200 requests / 10 s; stay under it at ~18 requests/s. */
const REQUEST_INTERVAL_MS = 55;
const MAX_IN_FLIGHT = 20;

const sleep = (ms: number): Promise<void> =>
    new Promise((resolve) => setTimeout(resolve, ms));

function enabled(value: LbankFlag): boolean {
    return value === true || value === 1 || value === "1" || value === "true";
}

function isOk(result: string | boolean | undefined): boolean {
    return result === true || result === "true";
}

export function parseLbankAssetConfigs(
    body: LbankConfigsResponse,
    requestedAsset: string,
): RawCoinNetwork[] {
    if (!isOk(body.result)) {
        // 10701: invalid/delisted asset code.
        if (body.error_code === 10701) return [];

        throw new Error(
            `LBank error${body.error_code ? ` ${body.error_code}` : ""}: ${body.msg ?? "request failed"}`,
        );
    }

    const networks: RawCoinNetwork[] = [];

    for (const row of body.data ?? []) {
        const label = row.chainName?.trim();

        if (!label) continue;

        const exchangeSymbol = (
            row.assetCode?.trim() || requestedAsset
        ).toUpperCase();

        networks.push({
            exchangeSymbol,
            network: label,
            depositEnabled: enabled(row.canDeposit),
            withdrawEnabled: enabled(row.canDraw),
            contractAddress: row.contractInfo?.trim() || undefined,
        });
    }

    return networks;
}

async function fetchAssetConfig(assetCode: string): Promise<RawCoinNetwork[]> {
    const url = `${LBANK_ASSET_CONFIGS_URL}?assetCode=${encodeURIComponent(assetCode)}`;
    const body = await fetchJson<LbankConfigsResponse>(url);

    return parseLbankAssetConfigs(body, assetCode);
}

async function fetchAssets(): Promise<string[]> {
    const body = await fetchJson<LbankPairsResponse>(LBANK_CURRENCY_PAIRS_URL);

    if (!isOk(body.result)) {
        throw new Error(
            `LBank error${body.error_code ? ` ${body.error_code}` : ""}: ${body.msg ?? "request failed"}`,
        );
    }

    const assets = new Set<string>();

    for (const pair of body.data ?? []) {
        const base = pair.split("_")[0]?.trim().toLowerCase();

        if (base) assets.add(base);
    }

    return [...assets];
}

export const lbankAdapter: ExchangeAdapter = {
    slug: "lbank",
    label: "LBank",
    reportsChains: true,

    async fetchNetworks(context?: FetchContext): Promise<RawCoinNetwork[]> {
        const assets = new Set(await fetchAssets());

        for (const symbol of context?.listedSymbols ?? []) {
            const asset = symbol.trim().toLowerCase();

            if (asset) assets.add(asset);
        }

        const assetList = [...assets];
        let nextIndex = 0;
        let nextStart = 0;

        const worker = async (): Promise<RawCoinNetwork[]> => {
            const rows: RawCoinNetwork[] = [];

            while (true) {
                const index = nextIndex;
                nextIndex += 1;

                if (index >= assetList.length) return rows;

                const now = Date.now();
                const start = Math.max(now, nextStart);
                nextStart = start + REQUEST_INTERVAL_MS;

                if (start > now) await sleep(start - now);

                const asset = assetList[index]!;

                for (const row of await fetchAssetConfig(asset)) {
                    rows.push(row);
                }
            }
        };

        const workers = Array.from(
            { length: Math.min(MAX_IN_FLIGHT, assetList.length) },
            async () => await worker(),
        );

        const results = await Promise.all(workers);

        const networks: RawCoinNetwork[] = [];

        for (const rows of results) {
            for (const row of rows) {
                networks.push(row);
            }
        }

        return networks;
    },
};
