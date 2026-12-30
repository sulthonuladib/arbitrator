import { RequestBudget } from "./request-budget";

/** Resyncs are collected and sent as one batch after this delay. */
const COLLECT_MS = 1000;

/**
 * Resyncs one coin may use at once, then one more every 3 minutes. A coin that
 * keeps breaking is held back by this, so it cannot use up the batches below.
 */
const COIN_BURST = 3;
const COIN_REFILL_MS = 3 * 60_000;

/**
 * Batches a connection may send at once, then one more a minute: 80 an hour at
 * most. Each is an unsubscribe and a subscribe, and exchanges cap those per
 * connection (Bitget 240 an hour, OKX 480).
 */
const BATCH_BURST = 20;
const BATCH_REFILL_MS = 60_000;

export type ResyncQueueOptions = {
    /** Resubscribe these coins now, in one batch. */
    onBatch: (keys: string[]) => void;
    log: (message: string) => void;
};

/**
 * Spaces out the resyncs of one connection. Coins that break around the same
 * time share a batch, and each coin has its own budget: one that breaks all the
 * time waits, while the others still recover after about a second.
 */
export class ResyncQueue {
    private readonly waiting = new Set<string>();
    /** Budgets of the coins that broke on this connection. */
    private readonly budgets = new Map<string, RequestBudget>();
    private readonly batches = new RequestBudget(BATCH_BURST, BATCH_REFILL_MS);
    private timer: ReturnType<typeof setTimeout> | undefined;
    private flushAt = 0;

    constructor(private readonly options: ResyncQueueOptions) {}

    add(key: string): void {
        if (this.waiting.has(key)) return;
        this.waiting.add(key);

        const waitMs = this.budgetOf(key).wait();

        if (waitMs > COLLECT_MS) {
            this.options.log(
                `${key} keeps breaking, next resync in ${Math.ceil(waitMs / 1000)}s`,
            );
        }

        this.schedule(Math.max(COLLECT_MS, waitMs));
    }

    has(key: string): boolean {
        return this.waiting.has(key);
    }

    /** No resync is needed any more, e.g. because a snapshot arrived. */
    cancel(key: string): void {
        this.waiting.delete(key);
    }

    /** The coin was unsubscribed. */
    forget(key: string): void {
        this.waiting.delete(key);
        this.budgets.delete(key);
    }

    /** The connection closed. The next one starts with full budgets. */
    reset(): void {
        clearTimeout(this.timer);
        this.timer = undefined;
        this.waiting.clear();
        this.budgets.clear();
        this.batches.reset();
    }

    private budgetOf(key: string): RequestBudget {
        const known = this.budgets.get(key);

        if (known) return known;
        const budget = new RequestBudget(COIN_BURST, COIN_REFILL_MS);
        this.budgets.set(key, budget);

        return budget;
    }

    /** Flush after `delayMs`, unless that already happens sooner. */
    private schedule(delayMs: number): void {
        const at = Date.now() + delayMs;

        if (this.timer !== undefined && this.flushAt <= at) return;
        clearTimeout(this.timer);
        this.flushAt = at;
        this.timer = setTimeout(() => {
            this.timer = undefined;
            this.flush();
        }, delayMs);
    }

    private flush(): void {
        const ready = [...this.waiting].filter(
            (key) => this.budgetOf(key).wait() === 0,
        );

        if (ready.length > 0) {
            const waitMs = this.batches.take();

            if (waitMs > 0) {
                this.options.log(`${ready.length} resyncs wait ${waitMs}ms`);
                this.schedule(waitMs);

                return;
            }

            for (const key of ready) {
                this.budgetOf(key).take();
                this.waiting.delete(key);
            }

            this.options.onBatch(ready);
        }

        if (this.waiting.size === 0) return;

        const waits = [...this.waiting].map((key) => this.budgetOf(key).wait());
        this.schedule(Math.min(...waits));
    }
}
