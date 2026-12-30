import { type Static, Type as t } from "typebox";
import { Value } from "typebox/value";

import { symbolSubscriptionSchema, workerStateSchema } from "./domain";

/** One live worker as reported by the sender orchestrator. */
export const workerStatusSchema = t.Object({
    id: t.String(),
    exchangeSlug: t.String(),
    symbols: t.Array(symbolSubscriptionSchema),
    state: workerStateSchema,
});

export type WorkerStatus = Static<typeof workerStatusSchema>;

/**
 * The books that follow their exchange right now. A coin whose connection is
 * down, or whose subscription failed, is left out. Redis may still hold an
 * older book of a coin: trust it only if it is the one published at `at`.
 */
export const liveBooksSchema = t.Object({
    exchanges: t.Array(
        t.Object({
            exchangeSlug: t.String(),
            books: t.Array(
                t.Object({
                    cmcId: t.Number(),
                    /** When the coin's newest book was published, in Unix ms. */
                    at: t.Number(),
                }),
            ),
        }),
    ),
});

export type LiveBooks = Static<typeof liveBooksSchema>;

export type ExchangeLiveBooks = LiveBooks["exchanges"][number];

export const orchestratorStatusSchema = t.Object({
    started: t.Array(t.String()),
    workers: t.Array(workerStatusSchema),
    /** Recent unexpected worker deaths per exchange slug. */
    failures: t.Record(t.String(), t.Number()),
    /** Desired subscription count per exchange (last reconcile). */
    desired: t.Record(t.String(), t.Number()),
    /** Max subscriptions one worker may hold, per exchange. */
    capacity: t.Record(t.String(), t.Number()),
    supported: t.Array(t.String()),
});

export type OrchestratorStatus = Static<typeof orchestratorStatusSchema>;

/** Error body the sender returns for failed start/reconcile calls. */
export const senderMessageSchema = t.Object({ message: t.String() });

export type SenderMessage = Static<typeof senderMessageSchema>;

export const senderStartResponseSchema = t.Object({ started: t.String() });

export type SenderStartResponse = Static<typeof senderStartResponseSchema>;

export const senderStopResponseSchema = t.Object({ stopped: t.String() });

export type SenderStopResponse = Static<typeof senderStopResponseSchema>;

/** Bulk start/stop request: one call mutates the whole selection at once. */
export const senderBatchRequestSchema = t.Object({
    slugs: t.Array(t.String({ minLength: 1 }), { minItems: 1 }),
});

export type SenderBatchRequest = Static<typeof senderBatchRequestSchema>;

export const senderBatchStartResponseSchema = t.Object({
    /** Slugs newly started by this call (already-running ones are omitted). */
    started: t.Array(t.String()),
    /** Requested slugs with no worker adapter. */
    skipped: t.Array(t.Object({ slug: t.String(), reason: t.String() })),
});

export type SenderBatchStartResponse = Static<
    typeof senderBatchStartResponseSchema
>;

export const senderBatchStopResponseSchema = t.Object({
    /** Slugs actually stopped by this call. */
    stopped: t.Array(t.String()),
});

export type SenderBatchStopResponse = Static<
    typeof senderBatchStopResponseSchema
>;

export const senderStatusEventSchema = t.Union([
    t.Object({
        type: t.Literal("snapshot"),
        status: orchestratorStatusSchema,
    }),
    t.Object({
        type: t.Literal("status"),
        status: orchestratorStatusSchema,
    }),
]);

export type SenderStatusEvent = Static<typeof senderStatusEventSchema>;

/** Redis key holding the exchanges the operator has started. */
export const StartedExchangesKey = "started-exchanges" as const;

const startedExchangesSchema = t.Array(t.String({ minLength: 1 }));

/** Slugs from Redis; empty when nothing was saved or it cannot be read. */
export function decodeStartedExchanges(raw: string | null): string[] {
    if (raw === null) return [];

    try {
        const parsed: unknown = JSON.parse(raw);

        return Value.Check(startedExchangesSchema, parsed) ? parsed : [];
    } catch {
        return [];
    }
}
