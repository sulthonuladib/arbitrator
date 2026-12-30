import { ASTER_ASSETS_URL } from "../config";
import { fetchJson } from "../http";
import type { RawCoinNetwork } from "../types";
import type { ExchangeAdapter } from "./types";

type AsterAsset = {
    name?: string;
    contractAddress?: string;
    isStock?: boolean;
};

export type AsterAssetsResponse = {
    code?: string;
    message?: string | null;
    data?: AsterAsset[] | null;
};

type AsterChain = { id: number; type: "EVM" | "SOLANA"; label: string };

/**
 * Networks Aster moves spot coins over. An asset row carries only a numeric
 * chain id, so each network is requested on its own and labelled here. "Aster
 * Chain" is where balances live, not a transfer network, so it is not listed.
 */
const CHAINS: readonly AsterChain[] = [
    { id: 1, type: "EVM", label: "ETH" },
    { id: 56, type: "EVM", label: "BSC" },
    { id: 42161, type: "EVM", label: "ARB" },
    { id: 101, type: "SOLANA", label: "SOL" },
];

function readAssets(body: AsterAssetsResponse): Map<string, AsterAsset> {
    if (body.code !== "000000" || !Array.isArray(body.data)) {
        throw new Error(`aster assets: ${body.message ?? body.code}`);
    }

    const assets = new Map<string, AsterAsset>();

    for (const asset of body.data) {
        const symbol = asset.name?.trim().toUpperCase();

        if (symbol && !asset.isStock) assets.set(symbol, asset);
    }

    return assets;
}

/**
 * Aster has no enabled flags: a coin is in the deposit list, the withdraw
 * list, both, or neither (BTC on Ethereum can only be withdrawn).
 */
export function mergeAsterAssets(
    network: string,
    depositBody: AsterAssetsResponse,
    withdrawBody: AsterAssetsResponse,
): RawCoinNetwork[] {
    const deposits = readAssets(depositBody);
    const withdrawals = readAssets(withdrawBody);

    return [...new Map([...withdrawals, ...deposits])].map(
        ([exchangeSymbol, asset]) => ({
            exchangeSymbol,
            network,
            depositEnabled: deposits.has(exchangeSymbol),
            withdrawEnabled: withdrawals.has(exchangeSymbol),
            contractAddress: asset.contractAddress?.trim() || undefined,
        }),
    );
}

function fetchAssets(
    direction: "deposit" | "withdraw",
    chain: AsterChain,
): Promise<AsterAssetsResponse> {
    const url = new URL(`${ASTER_ASSETS_URL}/${direction}/assets`);
    url.searchParams.set("chainIds", String(chain.id));
    url.searchParams.set("networks", chain.type);
    url.searchParams.set("accountType", "spot");

    return fetchJson<AsterAssetsResponse>(url.toString());
}

export const asterAdapter: ExchangeAdapter = {
    slug: "aster-pro",
    label: "Aster",
    reportsChains: true,

    async fetchNetworks(): Promise<RawCoinNetwork[]> {
        const networks: RawCoinNetwork[] = [];

        for (const chain of CHAINS) {
            const [deposits, withdrawals] = await Promise.all([
                fetchAssets("deposit", chain),
                fetchAssets("withdraw", chain),
            ]);

            networks.push(
                ...mergeAsterAssets(chain.label, deposits, withdrawals),
            );
        }

        return networks;
    },
};
