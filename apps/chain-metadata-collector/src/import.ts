import { lister } from "@arbitrator/sdk";

import { UNMAPPED_CHAIN } from "./config";
import { must } from "./lister";
import type { Snapshot } from "./types";

/** The chain-link fields an import run updates. */
type LinkFlagChanges = {
    withdrawEnabled?: boolean;
    depositEnabled?: boolean;
    network?: string | null;
    contract?: string | null;
};

export type ImportOptions = {
    /** Log the diff without writing anything. */
    dryRun?: boolean;
    /**
     * Remove a market's placeholder `UNMPD` link once the snapshot gives it a
     * real chain link via `--replace-unmapped`. **Default false**: the
     * placeholder is the operator's "not yet verified" marker and is removed by
     * hand, because only they can decide whether two venues settle on the same
     * network (e.g. a coin-level venue, which publishes no chain data).
     */
    replaceUnmapped?: boolean;
    /** Restrict the import to these exchange slugs. */
    only?: string[];
};

export type ImportSummary = {
    dryRun: boolean;
    chains: {
        created: number;
        reused: number;
        /** Existing chains moved to `pending`: only unresolved names use them. */
        markedPending: number;
        /** Pending chains moved back to `known`: a rule now resolves them. */
        markedKnown: number;
    };
    /** Snapshot rows resolved through an operator's saved chain mapping. */
    aliased: number;
    links: { created: number; updated: number; unchanged: number };
    unmappedRemoved: number;
    skipped: { exchange: number; market: number };
    warnings: string[];
};

/** A group of snapshot rows for one (market, chain) pair. */
type GroupedLink = {
    chainCode: string;
    chainName: string;
    withdrawEnabled: boolean;
    depositEnabled: boolean;
    networks: Set<string>;
    contract?: string;
};

/** The review state the import may set on a chain (never `approved`). */
type ImportedReviewStatus = "known" | "pending";

/**
 * Exchanges that must use the same chain name, independently, for it to count
 * as a known network without review: six venues all saying `ICP` is not a
 * spelling difference.
 */
export const AGREEING_EXCHANGES = 2;

/**
 * Whether a chain needs review. It is `known` when a canonical rule or a saved
 * name resolved it, or when enough exchanges use the same name; otherwise
 * only one exchange uses an unrecognised name (Bitget's `Morph`, Bybit's
 * `ARBI`) and a person decides whether it is a known chain under another name.
 */
export function reviewStatusFor(input: {
    resolved: boolean;
    exchangeIds: ReadonlySet<number>;
    /**
     * A coin linked to this chain has the chain's own code as its symbol, so
     * the label is the coin's native network (Gate `A`, `3ULL`; LBank
     * `ACCES`). Only counts on a chain a single exchange uses: two exchanges
     * agreeing is already handled by `AGREEING_EXCHANGES`, and a multi-coin
     * chain that merely contains a same-symbol token is not evidence.
     */
    nativeCoin?: boolean;
}): ImportedReviewStatus {
    return input.resolved ||
        input.exchangeIds.size >= AGREEING_EXCHANGES ||
        (input.exchangeIds.size === 1 && input.nativeCoin === true)
        ? "known"
        : "pending";
}

/**
 * Reconcile a scraped snapshot into lister's chain + chain_link tables.
 *
 * For every `(exchange, coin, network)` row:
 * - the exchange is matched by slug and the market by `exchangeSymbol`
 *   (falling back to the coin's canonical symbol);
 * - multiple labels of one coin that resolve to the same chain are merged:
 *   withdraw/deposit are OR-ed open, labels are joined for `network`, the first
 *   contract is kept;
 * - the exchange's chain name is first looked up in the operator's saved
 *   mappings (`chain_alias`, written by the UI's chain review): Bybit's
 *   `ARBI` imports as `ARB`;
 * - the chain is matched by code, or created from the exchange's (possibly
 *   unmapped) label. A chain that only unresolved names reach is `pending`
 *   (it waits in the chain review); one a canonical rule or a mapping reaches
 *   is `known`. An operator's `approved` chain is never changed;
 * - the chain link is created, or its flags/network/contract updated.
 *
 * Coin-level venues (Indodax without a key, Reku) report one row per coin with
 * no network. Their flags apply to every link of that market, and a market with
 * no links yet gets the `UNMPD` placeholder.
 *
 * Markets with no matching exchange/market row are counted and skipped — an
 * exchange lists far more coins than lister tracks. When a market gains a real
 * chain link and `replaceUnmapped` is on, its `UNMPD` placeholder link is
 * removed.
 */
export async function importSnapshot(
    snapshot: Snapshot,
    options: ImportOptions = {},
): Promise<ImportSummary> {
    const { dryRun = false, replaceUnmapped = false } = options;

    const only =
        options.only && options.only.length > 0
            ? new Set(options.only)
            : undefined;

    const summary: ImportSummary = {
        dryRun,
        chains: { created: 0, reused: 0, markedPending: 0, markedKnown: 0 },
        aliased: 0,
        links: { created: 0, updated: 0, unchanged: 0 },
        unmappedRemoved: 0,
        skipped: { exchange: 0, market: 0 },
        warnings: [],
    };

    let warningBudget = 25;

    const warn = (message: string): void => {
        summary.warnings.push(message);

        if (warningBudget > 0) {
            warningBudget -= 1;
            console.warn(`warn: ${message}`);
        }
    };

    const exchanges = must(
        "list exchanges",
        await lister.exchange.get({ query: { limit: -1 } }),
    ).data;

    const exchangeBySlug = new Map(exchanges.map((e) => [e.slug, e]));

    const cryptocurrencies = must(
        "list cryptocurrencies",
        await lister.cryptocurrency.get({ query: { limit: -1 } }),
    ).data;

    const coinById = new Map(cryptocurrencies.map((c) => [c.id, c]));

    const markets = must(
        "list markets",
        await lister.market.get({ query: {} }),
    );

    const marketByExchangeSymbol = new Map<string, (typeof markets)[number]>();
    const marketByCoinSymbol = new Map<string, (typeof markets)[number]>();

    for (const market of markets) {
        marketByExchangeSymbol.set(
            `${market.exchangeId}:${market.exchangeSymbol.toUpperCase()}`,
            market,
        );
        const coin = coinById.get(market.cryptocurrencyId);

        if (coin) {
            marketByCoinSymbol.set(
                `${market.exchangeId}:${coin.symbol.toUpperCase()}`,
                market,
            );
        }
    }

    const chains = must(
        "list chains",
        await lister.chain.get({ query: { limit: -1 } }),
    ).data;

    const chainIdByCode = new Map<string, number>(
        chains.map((chain) => [chain.code.toUpperCase(), chain.id]),
    );

    const reviewStatusByCode = new Map(
        chains.map((chain) => [chain.code.toUpperCase(), chain.reviewStatus]),
    );

    // Operator decisions from the chain review: an exchange's own name for a
    // chain that the canonical rules do not know.
    const aliases = must(
        "list chain aliases",
        await lister["chain-alias"].get({ query: {} }),
    );

    const aliasByExchangeLabel = new Map(
        aliases.map((alias) => [
            `${alias.exchangeId}:${alias.label.toUpperCase()}`,
            alias.chain,
        ]),
    );

    /**
     * Whether any row reaching a chain code was resolved (canonical rule or
     * saved mapping). A code that only unresolved rows reach is `pending`.
     */
    const resolvedByCode = new Map<string, boolean>();

    /** Exchanges whose snapshot rows reach each chain code. */
    const exchangeIdsByCode = new Map<string, Set<number>>();

    /** Coin symbols of the markets linked to each chain code. */
    const coinSymbolsByCode = new Map<string, Set<string>>();

    const chainCodeById = new Map(
        chains.map((chain) => [chain.id, chain.code.toUpperCase()]),
    );

    const coinSymbolByMarket = new Map(
        markets.map((market) => [
            market.id,
            coinById.get(market.cryptocurrencyId)?.symbol.toUpperCase(),
        ]),
    );

    const addCoinSymbol = (key: string, symbol: string | undefined): void => {
        if (!symbol) return;

        const symbols = coinSymbolsByCode.get(key) ?? new Set<string>();

        symbols.add(symbol);
        coinSymbolsByCode.set(key, symbols);
    };

    const unmappedChainId = chainIdByCode.get(
        UNMAPPED_CHAIN.code.toUpperCase(),
    );

    const links = must(
        "list chain links",
        await lister["chain-link"].get({ query: {} }),
    );

    const linkByMarketChain = new Map<string, (typeof links)[number]>();

    const unmappedLinksByMarket = new Map<
        number,
        Array<(typeof links)[number]>
    >();

    const exchangeIdByMarket = new Map(
        markets.map((market) => [market.id, market.exchangeId]),
    );

    /**
     * Exchanges already linked to each chain. Counted with the snapshot so a
     * run restricted with `--only` still sees the other venues' agreement.
     */
    const linkedExchangeIdsByChain = new Map<number, Set<number>>();

    for (const link of links) {
        linkByMarketChain.set(`${link.marketId}:${link.chainId}`, link);

        const linkedExchangeId = exchangeIdByMarket.get(link.marketId);

        if (linkedExchangeId !== undefined) {
            const linked =
                linkedExchangeIdsByChain.get(link.chainId) ?? new Set<number>();

            linked.add(linkedExchangeId);
            linkedExchangeIdsByChain.set(link.chainId, linked);
        }

        const linkedCode = chainCodeById.get(link.chainId);

        if (linkedCode) {
            addCoinSymbol(linkedCode, coinSymbolByMarket.get(link.marketId));
        }

        if (unmappedChainId !== undefined && link.chainId === unmappedChainId) {
            const bucket = unmappedLinksByMarket.get(link.marketId) ?? [];
            bucket.push(link);
            unmappedLinksByMarket.set(link.marketId, bucket);
        }
    }

    const createdChainCodes = new Set<string>();
    const referencedChainCodes = new Set<string>();
    let syntheticId = -1;

    /**
     * The review state this import implies for a chain, or `undefined` to
     * leave it alone: the placeholder, and chains only reached through
     * existing links (coin-level venues), carry no evidence either way.
     */
    const wantedStatus = (key: string): ImportedReviewStatus | undefined => {
        if (key === UNMAPPED_CHAIN.code.toUpperCase()) return undefined;

        const resolved = resolvedByCode.get(key);

        if (resolved === undefined) return undefined;

        const chainId = chainIdByCode.get(key);

        const exchangeIds = new Set([
            ...(exchangeIdsByCode.get(key) ?? []),
            ...(chainId === undefined
                ? []
                : (linkedExchangeIdsByChain.get(chainId) ?? [])),
        ]);

        const nativeCoin = coinSymbolsByCode.get(key)?.has(key) ?? false;

        return reviewStatusFor({ resolved, exchangeIds, nativeCoin });
    };

    /** Move an existing chain between `known` and `pending`; never `approved`. */
    const syncReviewStatus = async (
        key: string,
        chainId: number,
        code: string,
    ): Promise<void> => {
        const wanted = wantedStatus(key);
        const current = reviewStatusByCode.get(key);

        if (!wanted || !current || current === "approved" || current === wanted)
            return;

        console.log(`~ chain ${code} ${current} -> ${wanted}`);

        if (!dryRun && chainId > 0) {
            must(
                `mark chain ${code} ${wanted}`,
                await lister.chain({ id: chainId }).patch({
                    reviewStatus: wanted,
                }),
            );
        }

        reviewStatusByCode.set(key, wanted);

        if (wanted === "pending") summary.chains.markedPending += 1;
        else summary.chains.markedKnown += 1;
    };

    const ensureChain = async (code: string, name: string): Promise<number> => {
        const key = code.toUpperCase();
        referencedChainCodes.add(key);

        const existing = chainIdByCode.get(key);

        if (existing !== undefined) {
            await syncReviewStatus(key, existing, code);

            return existing;
        }

        createdChainCodes.add(key);
        const reviewStatus = wantedStatus(key) ?? "known";
        reviewStatusByCode.set(key, reviewStatus);

        if (dryRun) {
            const id = syntheticId--;
            chainIdByCode.set(key, id);
            console.log(`+ chain ${code} (${name}) [${reviewStatus}]`);

            return id;
        }

        const created = must(
            `add chain ${code}`,
            await lister.chain.post({ name, code, reviewStatus }),
        );

        chainIdByCode.set(created.code.toUpperCase(), created.id);
        console.log(
            `+ chain ${created.code} (${created.name}) [${reviewStatus}]`,
        );

        return created.id;
    };

    /** Find the lister market for a row, or count it as skipped. */
    const resolveMarket = (
        slug: string,
        symbol: string,
        detail: string,
    ): (typeof markets)[number] | undefined => {
        const exchange = exchangeBySlug.get(slug);

        if (!exchange) {
            summary.skipped.exchange += 1;
            warn(`exchange not in lister: ${slug} (${symbol} ${detail})`);

            return undefined;
        }

        const lookupKey = `${exchange.id}:${symbol.toUpperCase()}`;

        const market =
            marketByExchangeSymbol.get(lookupKey) ??
            marketByCoinSymbol.get(lookupKey);

        if (!market) {
            summary.skipped.market += 1;

            return undefined;
        }

        return market;
    };

    const groupedByMarket = new Map<number, Map<string, GroupedLink>>();

    const coinLevelByMarket = new Map<
        number,
        { withdrawEnabled: boolean; depositEnabled: boolean }
    >();

    const realLinkedMarketIds = new Set<number>();

    for (const row of snapshot.networks) {
        if (only && !only.has(row.exchangeSlug)) continue;

        const market = resolveMarket(
            row.exchangeSlug,
            row.exchangeSymbol,
            row.chainCode,
        );

        if (!market) continue;

        if (row.network === "") {
            const existing = coinLevelByMarket.get(market.id);

            coinLevelByMarket.set(market.id, {
                withdrawEnabled:
                    (existing?.withdrawEnabled ?? false) || row.withdrawEnabled,
                depositEnabled:
                    (existing?.depositEnabled ?? false) || row.depositEnabled,
            });
            continue;
        }

        const groups =
            groupedByMarket.get(market.id) ?? new Map<string, GroupedLink>();

        groupedByMarket.set(market.id, groups);

        // A saved mapping wins over the collector's own resolution: the
        // operator already decided what this exchange means by the name.
        const alias = aliasByExchangeLabel.get(
            `${market.exchangeId}:${row.chainCode.toUpperCase()}`,
        );

        if (alias) summary.aliased += 1;

        const chainCode = alias?.code ?? row.chainCode;
        const chainName = alias?.name ?? row.chainName;
        const key = chainCode.toUpperCase();

        const reaching = exchangeIdsByCode.get(key) ?? new Set<number>();
        reaching.add(market.exchangeId);
        exchangeIdsByCode.set(key, reaching);

        resolvedByCode.set(
            key,
            (resolvedByCode.get(key) ?? false) ||
                Boolean(alias) ||
                !row.unmapped,
        );

        addCoinSymbol(
            key,
            coinById.get(market.cryptocurrencyId)?.symbol.toUpperCase(),
        );

        const existing = groups.get(key);

        if (existing) {
            existing.withdrawEnabled ||= row.withdrawEnabled;
            existing.depositEnabled ||= row.depositEnabled;
            existing.networks.add(row.network);

            if (!existing.contract && row.contractAddress) {
                existing.contract = row.contractAddress;
            }
        } else {
            groups.set(key, {
                chainCode,
                chainName,
                withdrawEnabled: row.withdrawEnabled,
                depositEnabled: row.depositEnabled,
                networks: new Set([row.network]),
                contract: row.contractAddress,
            });
        }
    }

    const applyLink = async (
        slug: string,
        symbol: string,
        marketId: number,
        chainCode: string,
        chainName: string,
        withdrawEnabled: boolean,
        depositEnabled: boolean,
        network: string | null,
        contract: string | null,
    ): Promise<void> => {
        const chainId = await ensureChain(chainCode, chainName);
        const linkKey = `${marketId}:${chainId}`;
        const existing = linkByMarketChain.get(linkKey);

        if (!existing) {
            console.log(
                `+ link ${slug} ${symbol} -> ${chainCode} (dep:${depositEnabled} wd:${withdrawEnabled})`,
            );

            if (!dryRun) {
                const created = must(
                    `add chain link ${slug} ${symbol} ${chainCode}`,
                    await lister["chain-link"].post({
                        marketId,
                        chainId,
                        withdrawEnabled,
                        depositEnabled,
                        network,
                        contract,
                    }),
                );

                linkByMarketChain.set(linkKey, created);
            }

            summary.links.created += 1;

            return;
        }

        const changes: LinkFlagChanges = {};

        if (existing.withdrawEnabled !== withdrawEnabled) {
            changes.withdrawEnabled = withdrawEnabled;
        }

        if (existing.depositEnabled !== depositEnabled) {
            changes.depositEnabled = depositEnabled;
        }

        // Coin-level venues report no label/contract; keep whatever the
        // operator or a richer sync stored.
        if (network !== null && existing.network !== network) {
            changes.network = network;
        }

        if (contract !== null && existing.contract !== contract) {
            changes.contract = contract;
        }

        if (Object.keys(changes).length > 0) {
            console.log(
                `~ link ${slug} ${symbol} -> ${chainCode} (${Object.keys(changes).join(", ")})`,
            );

            if (!dryRun) {
                must(
                    `update chain link ${existing.id}`,
                    await lister["chain-link"]({ id: existing.id }).patch(
                        changes,
                    ),
                );
            }

            summary.links.updated += 1;
        } else {
            summary.links.unchanged += 1;
        }
    };

    // Real per-chain rows first: they create/update the exchange's links with
    // their labels and contracts.
    for (const [marketId, groups] of groupedByMarket) {
        const market = markets.find((m) => m.id === marketId);

        if (!market) continue;

        const exchange = exchanges.find((e) => e.id === market.exchangeId);

        if (!exchange) continue;

        for (const group of groups.values()) {
            const network = [...group.networks].sort().join(", ") || null;

            await applyLink(
                exchange.slug,
                market.exchangeSymbol,
                marketId,
                group.chainCode,
                group.chainName,
                group.withdrawEnabled,
                group.depositEnabled,
                network,
                group.contract ?? null,
            );

            if (
                group.chainCode.toUpperCase() !==
                UNMAPPED_CHAIN.code.toUpperCase()
            ) {
                realLinkedMarketIds.add(marketId);
            }
        }
    }

    // Coin-level venues: apply the coin-wide flags to every existing link,
    // and seed an UNMPD placeholder when the market has none yet.
    for (const [marketId, flags] of coinLevelByMarket) {
        const market = markets.find((m) => m.id === marketId);

        if (!market) continue;

        const exchange = exchanges.find((e) => e.id === market.exchangeId);

        if (!exchange) continue;

        const marketLinks = links.filter((link) => link.marketId === marketId);

        if (marketLinks.length === 0) {
            await applyLink(
                exchange.slug,
                market.exchangeSymbol,
                marketId,
                UNMAPPED_CHAIN.code,
                UNMAPPED_CHAIN.name,
                flags.withdrawEnabled,
                flags.depositEnabled,
                null,
                null,
            );

            continue;
        }

        for (const link of marketLinks) {
            const chain = chains.find((c) => c.id === link.chainId);
            const chainCode = chain?.code ?? UNMAPPED_CHAIN.code;
            const chainName = chain?.name ?? UNMAPPED_CHAIN.name;

            await applyLink(
                exchange.slug,
                market.exchangeSymbol,
                marketId,
                chainCode,
                chainName,
                flags.withdrawEnabled,
                flags.depositEnabled,
                link.network ?? null,
                link.contract ?? null,
            );
        }
    }

    if (replaceUnmapped && unmappedChainId !== undefined) {
        for (const marketId of realLinkedMarketIds) {
            for (const link of unmappedLinksByMarket.get(marketId) ?? []) {
                console.log(
                    `- unlink ${UNMAPPED_CHAIN.code} from market ${marketId}`,
                );

                if (!dryRun) {
                    must(
                        `remove chain link ${link.id}`,
                        await lister["chain-link"]({ id: link.id }).delete(),
                    );
                }

                summary.unmappedRemoved += 1;
            }
        }
    }

    summary.chains.created = createdChainCodes.size;
    summary.chains.reused = referencedChainCodes.size - createdChainCodes.size;

    return summary;
}
