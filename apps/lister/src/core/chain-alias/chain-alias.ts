import { and, asc, count, eq, inArray, sql } from "drizzle-orm";

import { database } from "../../database/connection";
import { disabledAtFor } from "../../utils/drizzle.util";
import { chainLink } from "../chain-link/chain-link.sql";
import { UNMAPPED_CHAIN_CODE } from "../chain/chain.constant";
import { chain } from "../chain/chain.sql";
import { exchange } from "../exchange/exchange.sql";
import { market } from "../market/market.sql";
import type {
    ChainAlias,
    ChainAliasApplyBody,
    ChainAliasApplyResult,
    ChainAliasListQuery,
    ChainAliasPreview,
    ChainAliasPreviewQuery,
} from "./chain-alias.schema";
import { chainAlias } from "./chain-alias.sql";

/** A failed request, mapped to an HTTP status by the route. */
export type ChainAliasFailure = {
    ok: false;
    status: 404 | 422;
    message: string;
};

export type ChainAliasOutcome<T> = { ok: true; value: T } | ChainAliasFailure;

type ChainRef = { id: number; name: string; code: string };

/** The fields of a chain link that a merge combines. */
export type MergeableLink = {
    withdrawEnabled: boolean;
    depositEnabled: boolean;
    network: string | null;
    contract: string | null;
};

/**
 * Join the exchange's raw labels of two links, keeping each label once and in
 * first-seen order: `BTC` + `BTC, SEGWITBTC` is `BTC, SEGWITBTC`.
 */
export function mergeNetworks(
    ...networks: Array<string | null>
): string | null {
    const labels = new Set<string>();

    for (const network of networks) {
        for (const label of network?.split(",") ?? []) {
            const trimmed = label.trim();

            if (trimmed) labels.add(trimmed);
        }
    }

    return labels.size > 0 ? [...labels].join(", ") : null;
}

/**
 * Fold a source link into the target link of the same market, with the
 * collector's rules for labels that resolve to one chain: flags are OR-ed open
 * (the network works if either label does), labels are joined, and the target
 * keeps its own contract unless it has none.
 */
export function mergeLinks(
    target: MergeableLink,
    source: MergeableLink,
): MergeableLink {
    return {
        withdrawEnabled: target.withdrawEnabled || source.withdrawEnabled,
        depositEnabled: target.depositEnabled || source.depositEnabled,
        network: mergeNetworks(target.network, source.network),
        contract: target.contract || source.contract || null,
    };
}

const isPlaceholder = (code: string) =>
    code.toUpperCase() === UNMAPPED_CHAIN_CODE;

const chainRefColumns = { id: chain.id, name: chain.name, code: chain.code };

const exchangeRefColumns = {
    id: exchange.id,
    name: exchange.name,
    slug: exchange.slug,
    logo: exchange.logo,
};

const aliasColumns = {
    id: chainAlias.id,
    exchangeId: chainAlias.exchangeId,
    label: chainAlias.label,
    chainId: chainAlias.chainId,
    createdAt: chainAlias.createdAt,
    exchange: exchangeRefColumns,
    chain: chainRefColumns,
};

async function findChain(id: number): Promise<ChainRef | undefined> {
    const rows = await database
        .select(chainRefColumns)
        .from(chain)
        .where(eq(chain.id, id));

    return rows[0];
}

const notFound = (what: string): ChainAliasFailure => ({
    ok: false,
    status: 404,
    message: `${what} not found`,
});

const invalid = (message: string): ChainAliasFailure => ({
    ok: false,
    status: 422,
    message,
});

export namespace ChainAliases {
    export async function list(
        query: ChainAliasListQuery = {},
    ): Promise<ChainAlias[]> {
        return await database
            .select(aliasColumns)
            .from(chainAlias)
            .innerJoin(exchange, eq(exchange.id, chainAlias.exchangeId))
            .innerJoin(chain, eq(chain.id, chainAlias.chainId))
            .where(
                query.exchangeId === undefined
                    ? undefined
                    : eq(chainAlias.exchangeId, query.exchangeId),
            )
            .orderBy(asc(exchange.name), asc(chainAlias.label));
    }

    async function getByIds(ids: number[]): Promise<ChainAlias[]> {
        if (ids.length === 0) return [];

        return await database
            .select(aliasColumns)
            .from(chainAlias)
            .innerJoin(exchange, eq(exchange.id, chainAlias.exchangeId))
            .innerJoin(chain, eq(chain.id, chainAlias.chainId))
            .where(inArray(chainAlias.id, ids))
            .orderBy(asc(exchange.name));
    }

    /**
     * What assigning `sourceChainId` would do: the exchanges that use it, the
     * links that move, and the chains other exchanges list the same
     * contracts on.
     */
    export async function preview(
        query: ChainAliasPreviewQuery,
    ): Promise<ChainAliasOutcome<ChainAliasPreview>> {
        const [source, target] = await Promise.all([
            findChain(query.sourceChainId),
            query.targetChainId === undefined
                ? Promise.resolve(undefined)
                : findChain(query.targetChainId),
        ]);

        if (!source) return notFound("chain");

        if (query.targetChainId !== undefined && !target)
            return notFound("target chain");

        const [usage, mergedRows, evidence] = await Promise.all([
            database
                .select({ exchange: exchangeRefColumns, links: count() })
                .from(chainLink)
                .innerJoin(market, eq(market.id, chainLink.marketId))
                .innerJoin(exchange, eq(exchange.id, market.exchangeId))
                .where(eq(chainLink.chainId, source.id))
                .groupBy(
                    exchange.id,
                    exchange.name,
                    exchange.slug,
                    exchange.logo,
                )
                .orderBy(asc(exchange.name)),
            target
                ? database.execute<{ count: number | string }>(sql`
                      select count(*) as "count"
                      from chain_link as source_link
                      where source_link."chainId" = ${source.id}
                          and exists (
                              select 1 from chain_link as target_link
                              where target_link."marketId" = source_link."marketId"
                                  and target_link."chainId" = ${target.id}
                          )
                  `)
                : Promise.resolve([]),
            // Same coin, same contract, another exchange, another chain.
            database.execute<{
                id: number;
                name: string;
                code: string;
                sharedContracts: number | string;
            }>(sql`
                select
                    other_chain.id as "id",
                    other_chain.name as "name",
                    other_chain.code as "code",
                    count(distinct source_market."cryptocurrencyId")
                        as "sharedContracts"
                from chain_link as source_link
                join market as source_market
                    on source_market.id = source_link."marketId"
                join market as other_market
                    on other_market."cryptocurrencyId"
                        = source_market."cryptocurrencyId"
                    and other_market."exchangeId" <> source_market."exchangeId"
                join chain_link as other_link
                    on other_link."marketId" = other_market.id
                    and lower(other_link.contract) = lower(source_link.contract)
                join chain as other_chain
                    on other_chain.id = other_link."chainId"
                where source_link."chainId" = ${source.id}
                    and coalesce(source_link.contract, '') <> ''
                    and other_link."chainId" <> ${source.id}
                    and upper(other_chain.code) <> ${UNMAPPED_CHAIN_CODE}
                    and other_chain."reviewStatus" <> 'pending'
                group by other_chain.id, other_chain.name, other_chain.code
                order by "sharedContracts" desc, other_chain.code asc
                limit 5
            `),
        ]);

        const exchanges = usage.map((row) => ({
            exchange: row.exchange,
            links: Number(row.links),
        }));

        const links = exchanges.reduce((sum, row) => sum + row.links, 0);

        return {
            ok: true,
            value: {
                source,
                target: target ?? null,
                exchanges,
                links,
                merged: Number(mergedRows[0]?.count ?? 0),
                // Only a majority is evidence: one omnichain token sharing an
                // address with ETH says nothing about the chain.
                suggestions: evidence
                    .map((row) => ({
                        chain: { id: row.id, name: row.name, code: row.code },
                        sharedContracts: Number(row.sharedContracts),
                    }))
                    .filter(
                        (suggestion) => suggestion.sharedContracts * 2 >= links,
                    ),
            },
        };
    }

    /**
     * Assign a chain to another one: it was only another exchange's name for
     * it. In one transaction, every link of the source chain moves to the
     * target (merged into the market's target link when it already has one),
     * each exchange that used the name gets a saved mapping for the next
     * import, mappings that pointed at the source follow it to the target, and
     * the now-unused source chain is deleted.
     */
    export async function apply(body: ChainAliasApplyBody): Promise<
        ChainAliasOutcome<
            ChainAliasApplyResult & {
                marketIds: number[];
                exchangeIds: number[];
            }
        >
    > {
        if (body.sourceChainId === body.targetChainId) {
            return invalid("Choose a different chain to assign it to.");
        }

        const [source, target] = await Promise.all([
            findChain(body.sourceChainId),
            findChain(body.targetChainId),
        ]);

        if (!source) return notFound("chain");

        if (!target) return notFound("target chain");

        if (isPlaceholder(source.code) || isPlaceholder(target.code)) {
            return invalid(
                `${UNMAPPED_CHAIN_CODE} is a placeholder, not a network. Link the market to its real chain on the coin's page instead.`,
            );
        }

        const label = source.code.toUpperCase();

        const result = await database.transaction(async (tx) => {
            const sourceLinks = await tx
                .select({
                    id: chainLink.id,
                    marketId: chainLink.marketId,
                    exchangeId: market.exchangeId,
                    withdrawEnabled: chainLink.withdrawEnabled,
                    depositEnabled: chainLink.depositEnabled,
                    network: chainLink.network,
                    contract: chainLink.contract,
                })
                .from(chainLink)
                .innerJoin(market, eq(market.id, chainLink.marketId))
                .where(eq(chainLink.chainId, source.id));

            const marketIds = sourceLinks.map((link) => link.marketId);

            const exchangeIds = [
                ...new Set(sourceLinks.map((link) => link.exchangeId)),
            ];

            const targetLinks =
                marketIds.length === 0
                    ? []
                    : await tx
                          .select()
                          .from(chainLink)
                          .where(
                              and(
                                  eq(chainLink.chainId, target.id),
                                  inArray(chainLink.marketId, marketIds),
                              ),
                          );

            const targetByMarket = new Map(
                targetLinks.map((link) => [link.marketId, link]),
            );

            let moved = 0;
            let merged = 0;

            for (const link of sourceLinks) {
                const existing = targetByMarket.get(link.marketId);

                if (!existing) {
                    await tx
                        .update(chainLink)
                        .set({ chainId: target.id })
                        .where(eq(chainLink.id, link.id));
                    moved += 1;
                    continue;
                }

                const next = mergeLinks(existing, link);

                await tx
                    .update(chainLink)
                    .set({
                        ...next,
                        depositDisabledAt: disabledAtFor(
                            next.depositEnabled,
                            chainLink.depositDisabledAt,
                        ),
                        withdrawDisabledAt: disabledAtFor(
                            next.withdrawEnabled,
                            chainLink.withdrawDisabledAt,
                        ),
                    })
                    .where(eq(chainLink.id, existing.id));
                await tx.delete(chainLink).where(eq(chainLink.id, link.id));
                merged += 1;
            }

            const saved =
                exchangeIds.length === 0
                    ? []
                    : await tx
                          .insert(chainAlias)
                          .values(
                              exchangeIds.map((exchangeId) => ({
                                  exchangeId,
                                  label,
                                  chainId: target.id,
                              })),
                          )
                          .onConflictDoUpdate({
                              target: [chainAlias.exchangeId, chainAlias.label],
                              set: {
                                  chainId: target.id,
                                  updatedAt: new Date(),
                              },
                          })
                          .returning({ id: chainAlias.id });

            // Names that were mapped to the source now mean the target, or
            // deleting the source would cascade them away.
            await tx
                .update(chainAlias)
                .set({ chainId: target.id, updatedAt: new Date() })
                .where(eq(chainAlias.chainId, source.id));

            const [remaining] = await tx
                .select({ count: count() })
                .from(chainLink)
                .where(eq(chainLink.chainId, source.id));

            const sourceChainDeleted = Number(remaining?.count ?? 0) === 0;

            if (sourceChainDeleted) {
                await tx.delete(chain).where(eq(chain.id, source.id));
            }

            return {
                aliasIds: saved.map((row) => row.id),
                moved,
                merged,
                sourceChainDeleted,
                marketIds,
                exchangeIds,
            };
        });

        return {
            ok: true,
            value: {
                aliases: await getByIds(result.aliasIds),
                moved: result.moved,
                merged: result.merged,
                sourceChainDeleted: result.sourceChainDeleted,
                marketIds: result.marketIds,
                exchangeIds: result.exchangeIds,
            },
        };
    }

    /**
     * Forget a mapping. Links it already moved stay on the target chain; if
     * the exchange still uses the name, the next import creates it again as a
     * pending chain for review.
     */
    export async function remove(id: number): Promise<ChainAlias | undefined> {
        const [alias] = await getByIds([id]);

        if (!alias) return undefined;

        await database.delete(chainAlias).where(eq(chainAlias.id, id));

        return alias;
    }
}
