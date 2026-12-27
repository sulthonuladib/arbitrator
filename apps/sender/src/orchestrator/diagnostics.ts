import type {
    SubscriptionDiagnostics,
    SubscriptionFailure,
} from "@arbitrator/contracts";

type FailureRecord = {
    exchangeSlug: string;
    cmcId: number;
    symbol: string;
    message: string;
    count: number;
    firstAt: string;
    lastAt: string;
};

type ErrorRecord = {
    exchangeSlug: string;
    message: string;
    count: number;
    firstAt: string;
    lastAt: string;
};

const failureKey = (exchangeSlug: string, cmcId: number) =>
    `${exchangeSlug}:${cmcId}`;

/**
 * Ephemeral diagnostics for one sender run: subscription failures per coin and
 * exchange-wide worker errors. Pruned on every reconcile against the desired
 * subscription set, so unassigned markets, disabled trades and removed routes
 * disappear without an explicit cleanup call.
 */
export class Diagnostics {
    private readonly failures = new Map<string, FailureRecord>();
    private readonly exchangeErrors = new Map<string, ErrorRecord>();
    /** exchange slug -> (cmcId -> symbol) the last reconcile wants streamed. */
    private desired = new Map<string, Map<number, string>>();

    setDesired(desired: Map<string, Map<number, string>>): void {
        this.desired = desired;
        this.prune();
    }

    subscribed(exchangeSlug: string, cmcIds: number[]): void {
        for (const cmcId of cmcIds) {
            this.failures.delete(failureKey(exchangeSlug, cmcId));
        }
    }

    unsubscribed(exchangeSlug: string, cmcIds: number[]): void {
        for (const cmcId of cmcIds) {
            this.failures.delete(failureKey(exchangeSlug, cmcId));
        }
    }

    /** A fresh connection clears errors that were tied to the old socket. */
    connected(exchangeSlug: string): void {
        for (const [key, record] of this.exchangeErrors) {
            if (record.exchangeSlug === exchangeSlug) {
                this.exchangeErrors.delete(key);
            }
        }
    }

    error(exchangeSlug: string, message: string, cmcIds?: number[]): void {
        const at = new Date().toISOString();

        if (cmcIds && cmcIds.length > 0) {
            for (const cmcId of cmcIds) {
                const key = failureKey(exchangeSlug, cmcId);
                const existing = this.failures.get(key);

                if (existing) {
                    existing.message = message;
                    existing.symbol = this.symbolFor(exchangeSlug, cmcId);
                    existing.count += 1;
                    existing.lastAt = at;
                } else {
                    this.failures.set(key, {
                        exchangeSlug,
                        cmcId,
                        symbol: this.symbolFor(exchangeSlug, cmcId),
                        message,
                        count: 1,
                        firstAt: at,
                        lastAt: at,
                    });
                }
            }

            return;
        }

        const key = `${exchangeSlug}\u0000${message}`;
        const existing = this.exchangeErrors.get(key);

        if (existing) {
            existing.count += 1;
            existing.lastAt = at;
        } else {
            this.exchangeErrors.set(key, {
                exchangeSlug,
                message,
                count: 1,
                firstAt: at,
                lastAt: at,
            });
        }
    }

    snapshot(): SubscriptionDiagnostics {
        const failures: SubscriptionFailure[] = [...this.failures.values()]
            .map((record) => ({ ...record }))
            .sort((a, b) => b.lastAt.localeCompare(a.lastAt));

        const exchangeErrors = [...this.exchangeErrors.values()]
            .map((record) => ({ ...record }))
            .sort((a, b) => b.lastAt.localeCompare(a.lastAt));

        return { failures, exchangeErrors };
    }

    private symbolFor(exchangeSlug: string, cmcId: number): string {
        return this.desired.get(exchangeSlug)?.get(cmcId) ?? String(cmcId);
    }

    private prune(): void {
        for (const [key, failure] of this.failures) {
            const wanted = this.desired.get(failure.exchangeSlug);

            if (!wanted || !wanted.has(failure.cmcId)) {
                this.failures.delete(key);
            }
        }

        for (const [key, error] of this.exchangeErrors) {
            if (!this.desired.has(error.exchangeSlug)) {
                this.exchangeErrors.delete(key);
            }
        }
    }
}
