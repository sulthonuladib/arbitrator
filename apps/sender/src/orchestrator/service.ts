import type {
    LiveBooks,
    OrchestratorStatus,
    SubscriptionDiagnostics,
    WorkerEvent,
} from "@arbitrator/contracts";
import { createLogger } from "@arbitrator/logger";

import { Diagnostics } from "./diagnostics";
import type { WorkerPool } from "./pool";
import {
    type DesiredSubscription,
    type ReconcileResult,
    reconcile,
} from "./reconcile";
import { getWorkerAdapter, workerAdapters } from "./registry";
import type { StartedStore } from "./started-store";

const logger = createLogger("arbitrator/sender/orchestrator");

/** Pause before trying again to resume after a restart. */
const RESUME_RETRY_MS = 3000;

/** Shape returned by `market.listTransferableCoins`. */
export type StartResult = { ok: true } | { ok: false; reason: string };

export type StopResult = { ok: true };

export type StartBatchResult = {
    started: string[];
    skipped: Array<{ slug: string; reason: string }>;
};

export type StopBatchResult = { stopped: string[] };

export type TransferableCoinsResult = {
    exchanges: Array<{
        id: number;
        slug: string;
        baseCurrency: "usdt" | "idr";
    }>;
    subscriptions: Array<{ exchangeId: number; cmcId: number; symbol: string }>;
    routes: Array<{
        aExchangeId: number;
        bExchangeId: number;
        cmcId: number;
        chainId: number;
    }>;
};

export type ListerGateway = {
    resolveExchangeIds(slugs: string[]): Promise<Map<string, number>>;
    listTransferableCoins(input: {
        exchangeIds: number[];
    }): Promise<TransferableCoinsResult>;

    syncOpportunities(exchangeIds: number[]): Promise<void>;
};

export type { OrchestratorStatus };

export class Orchestrator {
    private readonly started = new Set<string>();
    /**
     * What the operator started (`true`) or stopped (`false`) while the saved
     * list is still being loaded; `undefined` when it is not.
     */
    private early: Map<string, boolean> | undefined;
    private readonly listeners = new Set<
        (status: OrchestratorStatus) => void
    >();
    private notifyQueued = false;
    private expiryTimer: ReturnType<typeof setTimeout> | undefined;
    private debounce: ReturnType<typeof setTimeout> | undefined;
    private running = false;
    private pending = false;
    /** Snapshot of the desired subscriptions used by the last reconcile. */
    private readonly desiredByExchange = new Map<string, number>();
    private readonly diagnostics = new Diagnostics();
    /** exchange slug -> (cmcId -> symbol) currently wanted, for diagnostics. */
    private desiredSymbols = new Map<string, Map<number, string>>();

    constructor(
        private readonly pool: WorkerPool,
        private readonly lister: ListerGateway,
        private readonly debounceMs = 300,
        private readonly store?: StartedStore,
        private readonly resumeRetryMs = RESUME_RETRY_MS,
    ) {}

    /**
     * After a restart: start what was running before. Retries until it works,
     * because lister often restarts at the same moment and is not up yet.
     */
    async resume(): Promise<void> {
        let loaded = this.store === undefined;

        if (!loaded) this.early = new Map();

        while (true) {
            try {
                if (!loaded) {
                    this.restore((await this.store?.load()) ?? []);
                    loaded = true;
                }

                await this.runReconcile();

                return;
            } catch (cause) {
                logger.error(
                    `resume failed, trying again: ${
                        cause instanceof Error ? cause.message : String(cause)
                    }`,
                );
                await Bun.sleep(this.resumeRetryMs);
            }
        }
    }

    /** Start the saved exchanges, but keep what the operator did meanwhile. */
    private restore(slugs: string[]): void {
        const early = this.early;
        this.early = undefined;

        const resumed = slugs.filter(
            (slug) => getWorkerAdapter(slug) && early?.get(slug) !== false,
        );

        for (const slug of resumed) this.started.add(slug);

        // Not saved until now: the list would have lost the other exchanges.
        if (early && early.size > 0) this.save();

        if (resumed.length === 0) return;
        logger.info(`resuming ${resumed.join(", ")}`);
        this.notify();
    }

    private save(): void {
        this.store?.save([...this.started]).catch((cause: unknown) => {
            logger.error(`saving started exchanges failed: ${String(cause)}`);
        });
    }

    /** The operator started or stopped something: remember it and act on it. */
    private commit(): void {
        // While the saved list is loading, `restore` saves and `resume` acts.
        if (!this.early) {
            this.save();
            this.schedule();
        }

        this.notify();
    }

    start(slug: string): StartResult {
        const result = this.startBatch([slug]);
        const skipped = result.skipped.find((item) => item.slug === slug);

        if (skipped) return { ok: false, reason: skipped.reason };

        return { ok: true };
    }

    /**
     * Start a selection as one mutation: validate every slug, add the whole
     * batch to the started set, then trigger a single reconcile and status
     * push instead of one per exchange.
     */
    startBatch(slugs: string[]): StartBatchResult {
        const started: string[] = [];
        const skipped: Array<{ slug: string; reason: string }> = [];
        const seen = new Set<string>();

        for (const slug of slugs) {
            if (seen.has(slug)) continue;
            seen.add(slug);

            if (!getWorkerAdapter(slug)) {
                skipped.push({
                    slug,
                    reason: "exchange worker not implemented",
                });
                continue;
            }

            this.early?.set(slug, true);

            if (this.started.has(slug)) continue;
            this.started.add(slug);
            started.push(slug);
        }

        if (started.length > 0) this.commit();

        return { started, skipped };
    }

    stop(slug: string): StopResult {
        this.stopBatch([slug]);

        return { ok: true };
    }

    /** Stop a selection with one schedule/notify for the whole batch. */
    stopBatch(slugs: string[]): StopBatchResult {
        const stopped: string[] = [];
        const seen = new Set<string>();

        for (const slug of slugs) {
            if (seen.has(slug)) continue;
            seen.add(slug);
            this.early?.set(slug, false);

            if (this.started.delete(slug)) stopped.push(slug);
        }

        if (stopped.length > 0) this.commit();

        return { stopped };
    }

    status(): OrchestratorStatus {
        return {
            started: [...this.started],
            workers: this.pool.snapshot(),
            failures: this.pool.failureCounts(),
            desired: Object.fromEntries(this.desiredByExchange),
            capacity: Object.fromEntries(
                Object.entries(workerAdapters).map(([slug, adapter]) => [
                    slug,
                    adapter.maxSubscriptionsPerConnection,
                ]),
            ),
            supported: Object.keys(workerAdapters),
        };
    }

    /** The books that follow their exchange right now, for the engine. */
    liveBooks(): LiveBooks {
        return { exchanges: this.pool.liveBooks() };
    }

    /** Ephemeral per-run diagnostics: failed subscriptions and worker errors. */
    diagnosticsSnapshot(): SubscriptionDiagnostics {
        return this.diagnostics.snapshot();
    }

    /** Forward worker events into the diagnostics store. */
    handleWorkerEvent(
        _workerId: string,
        exchangeSlug: string,
        event: WorkerEvent,
    ): void {
        if (event.type === "subscribed") {
            this.diagnostics.subscribed(exchangeSlug, event.cmcIds);

            return;
        }

        if (event.type === "unsubscribed") {
            this.diagnostics.unsubscribed(exchangeSlug, event.cmcIds);

            return;
        }

        if (event.type === "state") {
            if (event.state === "connected" || event.state === "reconnected") {
                this.diagnostics.connected(exchangeSlug);
            }

            return;
        }

        if (event.type === "error") {
            this.diagnostics.error(exchangeSlug, event.message, event.cmcIds);
        }
    }

    /** Called when lister emits `metadata.changed`. No-op with nothing running. */
    notifyMetadataChanged(): void {
        if (this.started.size === 0) return;
        this.schedule();
    }

    /** Whether an exchange is still started, so the pool only respawns live work. */
    isStarted(slug: string): boolean {
        return this.started.has(slug);
    }

    subscribe(listener: (status: OrchestratorStatus) => void): () => void {
        this.listeners.add(listener);

        return () => {
            this.listeners.delete(listener);
        };
    }

    /** Called by the pool after any topology or worker-state mutation. */
    handlePoolChanged(): void {
        this.notify();
    }

    private notify(): void {
        if (this.notifyQueued) return;
        this.notifyQueued = true;
        queueMicrotask(() => {
            this.notifyQueued = false;

            if (this.listeners.size === 0) return;
            const status = this.status();

            for (const listener of this.listeners) listener(status);
            this.scheduleExpiryPush(status);
        });
    }

    private scheduleExpiryPush(status: OrchestratorStatus): void {
        if (this.expiryTimer) clearTimeout(this.expiryTimer);
        this.expiryTimer = undefined;

        if (Object.keys(status.failures).length === 0) return;
        this.expiryTimer = setTimeout(() => {
            this.expiryTimer = undefined;

            if (this.listeners.size === 0) return;
            const next = this.status();

            for (const listener of this.listeners) listener(next);
            this.scheduleExpiryPush(next);
        }, 16_000);
    }

    private schedule(): void {
        if (this.debounce) clearTimeout(this.debounce);
        this.debounce = setTimeout(() => {
            this.debounce = undefined;
            void this.runReconcile().catch((cause: unknown) => {
                logger.error(
                    `reconcile failed: ${
                        cause instanceof Error ? cause.message : String(cause)
                    }`,
                );
            });
        }, this.debounceMs);
    }

    /** Single-flight: a trigger arriving mid-run re-runs once afterwards. */
    async runReconcile(): Promise<void> {
        // Without the saved list this would clear every opportunity; `resume`
        // reconciles as soon as it is there.
        if (this.early) return;

        if (this.running) {
            this.pending = true;

            return;
        }

        this.running = true;

        try {
            do {
                this.pending = false;
                await this.reconcileOnce();
            } while (this.pending);
        } finally {
            this.running = false;
        }
    }

    private async reconcileOnce(): Promise<void> {
        const started = [...this.started];

        if (started.length < 2) {
            this.desiredByExchange.clear();
            this.desiredSymbols = new Map();
            this.diagnostics.setDesired(this.desiredSymbols);
            this.apply(
                reconcile({
                    startedExchanges: [],
                    desired: [],
                    currentWorkers: this.pool.snapshot(),
                    configs: workerAdapters,
                }),
            );
            // Nothing is arbitrageable: drop every persisted leg.
            await this.lister.syncOpportunities([]);
            this.notify();

            return;
        }

        const idBySlug = await this.lister.resolveExchangeIds(started);

        const exchangeIds = started
            .values()
            .map((slug) => idBySlug.get(slug))
            .filter((id): id is number => id !== undefined)
            .toArray();

        const desired: DesiredSubscription[] = [];

        if (exchangeIds.length >= 2) {
            const data = await this.lister.listTransferableCoins({
                exchangeIds,
            });

            const slugById = new Map(
                data.exchanges.map((row) => [row.id, row.slug]),
            );

            for (const subscription of data.subscriptions) {
                const slug = slugById.get(subscription.exchangeId);

                if (slug) {
                    desired.push({
                        exchangeSlug: slug,
                        cmcId: subscription.cmcId,
                        symbol: subscription.symbol,
                    });
                }
            }
        }

        this.desiredByExchange.clear();
        this.desiredSymbols = new Map();

        for (const item of desired) {
            this.desiredByExchange.set(
                item.exchangeSlug,
                (this.desiredByExchange.get(item.exchangeSlug) ?? 0) + 1,
            );

            const symbols =
                this.desiredSymbols.get(item.exchangeSlug) ??
                new Map<number, string>();

            symbols.set(item.cmcId, item.symbol);
            this.desiredSymbols.set(item.exchangeSlug, symbols);
        }

        this.diagnostics.setDesired(this.desiredSymbols);

        this.apply(
            reconcile({
                startedExchanges: started,
                desired,
                currentWorkers: this.pool.snapshot(),
                configs: workerAdapters,
                workerIdFactory: (slug) => this.pool.nextWorkerId(slug),
            }),
        );

        // Keep persisted legs in lockstep with the started set + current metadata.
        await this.lister.syncOpportunities(exchangeIds);
        this.notify();
    }

    private apply(result: ReconcileResult): void {
        if (result.commands.length > 0) {
            const counts = new Map<string, number>();

            for (const command of result.commands) {
                const key = `${command.type} ${command.exchangeSlug}`;
                counts.set(key, (counts.get(key) ?? 0) + 1);
            }

            logger.info(
                `reconcile: ${[...counts].map(([key, n]) => `${key} x${n}`).join(", ")}`,
            );
        }

        this.pool.apply(result.commands);
    }
}
