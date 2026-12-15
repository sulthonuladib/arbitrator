import { t } from "elysia";
import type { Static } from "typebox";

import { isoDateTimeSchema, typedSchema } from "../../common/typebox";

const exchangeRefSchema = t.Object({
    id: t.Integer(),
    name: t.String(),
    slug: t.String(),
    logo: t.String(),
});

const chainRefSchema = t.Object({
    id: t.Integer(),
    name: t.String(),
    code: t.String(),
});

type ExchangeRef = Static<typeof exchangeRefSchema>;

type ChainRef = Static<typeof chainRefSchema>;

type ChainAliasRow = {
    id: number;
    exchangeId: number;
    /** The exchange's chain name as the collector resolves it, upper-cased. */
    label: string;
    chainId: number;
    exchange: ExchangeRef;
    chain: ChainRef;
    createdAt: Date;
};

export const chainAliasSchema = typedSchema<ChainAliasRow>(
    t.Object({
        id: t.Integer(),
        exchangeId: t.Integer(),
        label: t.String(),
        chainId: t.Integer(),
        exchange: exchangeRefSchema,
        chain: chainRefSchema,
        createdAt: isoDateTimeSchema,
    }),
);

export type ChainAlias = Static<typeof chainAliasSchema>;

export type ChainAliasListQuery = { exchangeId?: number };

export const chainAliasListQuerySchema = typedSchema<ChainAliasListQuery>(
    t.Object({ exchangeId: t.Optional(t.Integer()) }),
);

export type ChainAliasPreviewQuery = {
    sourceChainId: number;
    targetChainId?: number;
};

export const chainAliasPreviewQuerySchema = typedSchema<ChainAliasPreviewQuery>(
    t.Object({
        sourceChainId: t.Integer(),
        /** When set, `merged` counts the markets already on this chain. */
        targetChainId: t.Optional(t.Integer()),
    }),
);

type ChainAliasSuggestionRow = {
    chain: ChainRef;
    /**
     * Coins whose contract on the source chain is a contract another exchange
     * lists on `chain`: the strongest sign the two names mean one network.
     */
    sharedContracts: number;
};

type ChainAliasPreviewRow = {
    source: ChainRef;
    /** The target, when the query named one. */
    target: ChainRef | null;
    /** Exchanges using the source chain: each gets a saved mapping. */
    exchanges: Array<{ exchange: ExchangeRef; links: number }>;
    /** Chain links that move to the target. */
    links: number;
    /** Of those, markets that already have the target and get merged. */
    merged: number;
    suggestions: ChainAliasSuggestionRow[];
};

export const chainAliasPreviewSchema = typedSchema<ChainAliasPreviewRow>(
    t.Object({
        source: chainRefSchema,
        target: t.Union([chainRefSchema, t.Null()]),
        exchanges: t.Array(
            t.Object({ exchange: exchangeRefSchema, links: t.Integer() }),
        ),
        links: t.Integer(),
        merged: t.Integer(),
        suggestions: t.Array(
            t.Object({
                chain: chainRefSchema,
                sharedContracts: t.Integer(),
            }),
        ),
    }),
);

export type ChainAliasPreview = Static<typeof chainAliasPreviewSchema>;

export type ChainAliasApplyBody = {
    sourceChainId: number;
    targetChainId: number;
};

export const chainAliasApplyBodySchema = typedSchema<ChainAliasApplyBody>(
    t.Object({
        sourceChainId: t.Integer(),
        targetChainId: t.Integer(),
    }),
);

type ChainAliasApplyRow = {
    /** One saved mapping per exchange that used the source chain. */
    aliases: ChainAliasRow[];
    /** Links re-pointed from the source chain to the target. */
    moved: number;
    /** Links folded into a target link the market already had. */
    merged: number;
    /** The source chain was deleted (it always is once nothing uses it). */
    sourceChainDeleted: boolean;
};

export const chainAliasApplySchema = typedSchema<ChainAliasApplyRow>(
    t.Object({
        aliases: t.Array(chainAliasSchema),
        moved: t.Integer(),
        merged: t.Integer(),
        sourceChainDeleted: t.Boolean(),
    }),
);

export type ChainAliasApplyResult = Static<typeof chainAliasApplySchema>;
