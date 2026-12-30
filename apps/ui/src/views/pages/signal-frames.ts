import { type Static, Type } from "typebox";

import { MAX_PANES } from "./signal-panes";

/**
 * What the signal page gets from the server, and only what it draws.
 *
 * Exchanges come once, with the page. Coins come once per connection, with the
 * first signal that needs them. Signals name both by ID, so the socket is left
 * with the numbers. Shared with the browser scripts, so this module stays free
 * of server and DOM imports.
 */

const ExchangeSchema = Type.Object({
    id: Type.Integer(),
    name: Type.String(),
    slug: Type.String(),
    logo: Type.String(),
    baseCurrency: Type.Union([Type.Literal("usdt"), Type.Literal("idr")]),
});

export type SignalExchange = Static<typeof ExchangeSchema>;

export const ExchangesSchema = Type.Array(ExchangeSchema);

const CoinSchema = Type.Object({
    /** The catalog's own ID, which the edit button opens. */
    id: Type.Integer(),
    cmcId: Type.Integer(),
    name: Type.String(),
    symbol: Type.String(),
});

export type SignalCoin = Static<typeof CoinSchema>;

/** What the signals in a page refer to. */
export const CatalogSchema = Type.Object({
    exchanges: ExchangesSchema,
    coins: Type.Array(CoinSchema),
});

export type Catalog = Static<typeof CatalogSchema>;

/** The numbers that move on every tick; everything else on a card is fixed. */
const metrics = {
    buyPrice: Type.Number(),
    sellPrice: Type.Number(),
    buyVolume: Type.Number(),
    sellVolume: Type.Number(),
    profitPercentage: Type.Number(),
    profitVolume: Type.Number(),
    /** Seconds the gap has been open (`roundAge`); null in the old search. */
    openFor: Type.Union([Type.Number(), Type.Null()]),
};

// SAFETY: `metrics` is a plain literal, so its own keys are all it has.
const METRIC_NAMES = Object.keys(metrics) as Array<keyof typeof metrics>;

const SignalSchema = Type.Object({
    cmcId: Type.Integer(),
    buyExchangeId: Type.Integer(),
    sellExchangeId: Type.Integer(),
    /** What each exchange calls the coin. */
    buyExchangeSymbol: Type.String(),
    sellExchangeSymbol: Type.String(),
    ...metrics,
});

export type Signal = Static<typeof SignalSchema>;

export type SignalMetrics = Pick<Signal, keyof typeof metrics>;

/** A signal with what it refers to, ready to draw. */
export type CardSignal = Signal & {
    buyExchange: SignalExchange;
    sellExchange: SignalExchange;
    coin: SignalCoin;
};

/** The signals a list starts with, before the page's socket answers. */
export const SnapshotSchema = Type.Array(SignalSchema);

const frame = {
    channel: Type.String(),
    /** Coins of these signals that this connection was not told about yet. */
    coins: Type.Array(CoinSchema),
};

/** Everything a channel holds: sent on joining it. */
const FullFrameSchema = Type.Object({
    type: Type.Literal("full"),
    ...frame,
    signals: Type.Array(SignalSchema),
});

/** What changed in a channel since its last frame. */
const DiffFrameSchema = Type.Object({
    type: Type.Literal("diff"),
    ...frame,
    /** New signals, and known ones whose fixed part changed. */
    added: Type.Array(SignalSchema),
    /** Only the numbers that moved. */
    updated: Type.Array(
        Type.Object({
            id: Type.String(),
            ...Type.Partial(Type.Object(metrics)).properties,
        }),
    ),
    removed: Type.Array(Type.String()),
});

export const FrameSchema = Type.Union([FullFrameSchema, DiffFrameSchema]);

export type FullFrame = Static<typeof FullFrameSchema>;

export type DiffFrame = Static<typeof DiffFrameSchema>;

export type Frame = Static<typeof FrameSchema>;

/** The browser's only message: every list on the page, replacing the last set. */
export const SubscribeSchema = Type.Object({
    lists: Type.Array(
        Type.Object({
            orderBy: Type.Union([
                Type.Literal("profitPercentage"),
                Type.Literal("profitVolume"),
            ]),
            routes: Type.Array(Type.String()),
            volume: Type.String(),
            minimumProfit: Type.Integer({ minimum: 0 }),
        }),
        { maxItems: MAX_PANES },
    ),
});

export type Subscribe = Static<typeof SubscribeSchema>;

/** Identifies a signal: one coin going from one exchange to another. */
export function signalId({
    cmcId,
    buyExchangeId,
    sellExchangeId,
}: Pick<Signal, "cmcId" | "buyExchangeId" | "sellExchangeId">): string {
    return `${cmcId}-${buyExchangeId}-${sellExchangeId}`;
}

/** Whether a signal's card only needs new numbers, not to be drawn again. */
export function isSameCard(before: Signal, after: Signal): boolean {
    return (
        before.buyExchangeSymbol === after.buyExchangeSymbol &&
        before.sellExchangeSymbol === after.sellExchangeSymbol &&
        // The old search has no such number, so its cards have a row less.
        (before.openFor === null) === (after.openFor === null)
    );
}

/** The numbers that moved, or null when none did. */
export function changedMetrics(
    before: SignalMetrics,
    after: SignalMetrics,
): Partial<SignalMetrics> | null {
    const moved = METRIC_NAMES.filter((name) => before[name] !== after[name]);

    if (moved.length === 0) return null;

    const changed: Partial<SignalMetrics> = {};

    const copy = <Name extends keyof SignalMetrics>(name: Name) => {
        changed[name] = after[name];
    };

    for (const name of moved) copy(name);

    return changed;
}
