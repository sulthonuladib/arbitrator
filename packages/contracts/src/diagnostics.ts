import { type Static, Type as t } from "typebox";

/** A coin subscription the exchange refused or timed out on. */
export const subscriptionFailureSchema = t.Object({
    exchangeSlug: t.String(),
    cmcId: t.Integer(),
    symbol: t.String(),
    message: t.String(),
    /** How many times this same subscription failed in this sender run. */
    count: t.Integer(),
    firstAt: t.String({ format: "date-time" }),
    lastAt: t.String({ format: "date-time" }),
});

export type SubscriptionFailure = Static<typeof subscriptionFailureSchema>;

/** An exchange-wide error that could not be attributed to one coin. */
export const exchangeErrorSchema = t.Object({
    exchangeSlug: t.String(),
    message: t.String(),
    count: t.Integer(),
    firstAt: t.String({ format: "date-time" }),
    lastAt: t.String({ format: "date-time" }),
});

export type ExchangeError = Static<typeof exchangeErrorSchema>;

/**
 * Ephemeral per-run diagnostics from the sender orchestrator.
 *
 * The sender prunes entries when their exchange stops or their coin is no
 * longer desired (market unassigned, trade disabled, route removed), and when
 * a subscription succeeds.
 */
export const subscriptionDiagnosticsSchema = t.Object({
    failures: t.Array(subscriptionFailureSchema),
    exchangeErrors: t.Array(exchangeErrorSchema),
});

export type SubscriptionDiagnostics = Static<
    typeof subscriptionDiagnosticsSchema
>;
