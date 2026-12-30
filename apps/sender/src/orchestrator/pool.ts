import {
    type ExchangeLiveBooks,
    type JsonValue,
    type SymbolSubscription,
    type WorkerCommand,
    type WorkerEvent,
    workerEventSchema,
    type WorkerState,
    type WorkerStatus,
} from "@arbitrator/contracts";
import { Value } from "typebox/value";

import type { ReconcileCommand, WorkerSnapshot } from "./reconcile";
import { getWorkerAdapter, type WorkerAdapter } from "./registry";
import { type LiveBook, WorkerBooks } from "./worker-books";

/** The subset of a Worker the pool uses; faked in tests. */
export type WorkerLike = {
    postMessage(message: WorkerCommand): void;
    terminate(): void | Promise<number>;
    /** A worker posts plain data; it is checked before the pool reads it. */
    on(event: "message", listener: (message: JsonValue) => void): void;
    on(event: "error", listener: (error: Error) => void): void;
    on(event: "exit", listener: (exitCode: number) => void): void;
};

export type SpawnWorker = (spec: {
    exchangeSlug: string;
    symbols: SymbolSubscription[];
    adapter: WorkerAdapter;
}) => WorkerLike;

export const spawnThreadWorker: SpawnWorker = ({
    exchangeSlug,
    symbols,
    adapter,
}) =>
    adapter.createWorker({
        workerData: {
            exchange: exchangeSlug,
            threadId: `${exchangeSlug}-orderbook`,
            symbols,
        },
    });

export type PoolEvents = {
    onWorkerEvent?: (
        workerId: string,
        event: WorkerEvent,
        exchangeSlug: string,
    ) => void;
    /** Called when a worker dies on its own (error/exit), so the service can reconcile. */
    onWorkerFailure?: (
        workerId: string,
        exchangeSlug: string,
        code?: number,
    ) => void;
    /** Whether process-level respawn is still wanted for this exchange. */
    shouldRespawn?: (exchangeSlug: string) => boolean;
    /** Called after any topology or worker-state mutation, to push a status event. */
    onChanged?: () => void;
};

/** Re-exported from contracts so callers keep importing from the pool. */
export type { WorkerStatus };

type Entry = {
    snapshot: WorkerSnapshot;
    handle: WorkerLike;
    books: WorkerBooks;
};

export class WorkerPool {
    private readonly workers = new Map<string, Entry>();
    private readonly stopping = new Set<string>();
    /** Last connection state reported by each live worker. */
    private readonly states = new Map<string, WorkerState>();
    /** Unexpected worker deaths, surfaced as short-lived "exited" counts. */
    private readonly failures: Array<{ exchangeSlug: string; at: number }> = [];
    /** Consecutive unexpected exits per exchange, drives respawn backoff. */
    private readonly consecutiveFailures = new Map<string, number>();
    /** Pending process-respawn timers, cleared on shutdown. */
    private readonly respawnTimers = new Set<ReturnType<typeof setTimeout>>();
    private sequence = 0;

    constructor(
        private readonly spawn: SpawnWorker = spawnThreadWorker,
        private readonly events: PoolEvents = {},
        private readonly respawnBaseDelayMs = 1000,
    ) {}

    nextWorkerId = (exchangeSlug: string): string => {
        const id = `${exchangeSlug}:${this.sequence}`;
        this.sequence += 1;

        return id;
    };

    snapshot(): WorkerStatus[] {
        return [...this.workers.values()].map((entry) => ({
            id: entry.snapshot.id,
            exchangeSlug: entry.snapshot.exchangeSlug,
            symbols: [...entry.snapshot.symbols],
            state: this.states.get(entry.snapshot.id) ?? "disconnected",
        }));
    }

    /** The books that follow their exchange right now, per exchange. */
    liveBooks(): ExchangeLiveBooks[] {
        const byExchange = new Map<string, LiveBook[]>();

        for (const { snapshot, books } of this.workers.values()) {
            const known = byExchange.get(snapshot.exchangeSlug) ?? [];
            known.push(...books.list());
            byExchange.set(snapshot.exchangeSlug, known);
        }

        return [...byExchange].map(([exchangeSlug, books]) => ({
            exchangeSlug,
            books,
        }));
    }

    failureCounts(windowMs = 15_000) {
        this.pruneFailures(Date.now() - windowMs);

        const counts = new Map<string, number>();

        for (const failure of this.failures) {
            counts.set(
                failure.exchangeSlug,
                (counts.get(failure.exchangeSlug) ?? 0) + 1,
            );
        }

        return Object.fromEntries(counts);
    }

    private pruneFailures(cutoff: number): void {
        while (this.failures.length > 0 && this.failures[0]!.at < cutoff) {
            this.failures.shift();
        }
    }

    apply(commands: ReconcileCommand[]): void {
        for (const command of commands) {
            switch (command.type) {
                case "spawn":
                    this.startWorker(
                        command.workerId,
                        command.exchangeSlug,
                        command.symbols,
                    );
                    break;
                case "terminate":
                    this.terminateWorker(command.workerId);
                    break;
                case "subscribe":
                    this.post(command.workerId, {
                        type: "subscribe",
                        symbols: command.symbols,
                    });
                    this.mergeSymbols(command.workerId, command.symbols, "add");
                    break;
                case "unsubscribe":
                    this.post(command.workerId, {
                        type: "unsubscribe",
                        symbols: command.symbols,
                    });
                    this.mergeSymbols(
                        command.workerId,
                        command.symbols,
                        "remove",
                    );
                    break;
            }
        }
    }

    terminateAll(): void {
        for (const timer of this.respawnTimers) clearTimeout(timer);
        this.respawnTimers.clear();

        for (const workerId of this.workers.keys()) {
            this.terminateWorker(workerId);
        }
    }

    private startWorker(
        workerId: string,
        exchangeSlug: string,
        symbols: SymbolSubscription[],
    ): void {
        const adapter = getWorkerAdapter(exchangeSlug);

        if (!adapter) return;

        const handle = this.spawn({ exchangeSlug, symbols, adapter });
        handle.on("message", (message) => {
            if (!Value.Check(workerEventSchema, message)) return;
            const entry = this.workers.get(workerId);

            entry?.books.handle(message, entry.snapshot.symbols, Date.now());

            if (message.type === "state") {
                this.setState(workerId, exchangeSlug, message.state);
            }

            this.events.onWorkerEvent?.(workerId, message, exchangeSlug);
        });
        handle.on("error", (error) => {
            this.events.onWorkerEvent?.(
                workerId,
                {
                    type: "error",
                    message: error.stack ?? error.message,
                },
                exchangeSlug,
            );
            this.dropWorker(workerId);
        });
        handle.on("exit", (exitCode) => {
            if (this.stopping.delete(workerId)) return;
            this.dropWorker(workerId, exitCode);
        });

        this.workers.set(workerId, {
            snapshot: { id: workerId, exchangeSlug, symbols: [...symbols] },
            handle,
            books: new WorkerBooks(),
        });
        this.events.onChanged?.();
    }

    private setState(
        workerId: string,
        exchangeSlug: string,
        state: WorkerState,
    ): void {
        const previous = this.states.get(workerId);
        this.states.set(workerId, state);

        if (state === "connected" || state === "reconnected") {
            this.consecutiveFailures.delete(exchangeSlug);
        }

        if (previous !== state) this.events.onChanged?.();
    }

    private terminateWorker(workerId: string): void {
        const entry = this.workers.get(workerId);

        if (!entry) return;
        this.workers.delete(workerId);
        this.states.delete(workerId);
        this.stopping.add(workerId);
        void entry.handle.terminate();
        this.events.onChanged?.();
    }

    private dropWorker(workerId: string, code?: number): void {
        const entry = this.workers.get(workerId);

        if (!entry) return;
        this.workers.delete(workerId);
        this.states.delete(workerId);

        const { exchangeSlug, symbols } = entry.snapshot;

        // Retain a short window of deaths so a crash-loop reads as "exited".
        const at = Date.now();
        this.pruneFailures(at - 60_000);
        this.failures.push({ exchangeSlug, at });

        this.events.onWorkerFailure?.(workerId, exchangeSlug, code);

        this.events.onChanged?.();
        this.scheduleRespawn(exchangeSlug, symbols);
    }

    private scheduleRespawn(
        exchangeSlug: string,
        symbols: SymbolSubscription[],
    ): void {
        if (symbols.length === 0) return;

        const attempt = (this.consecutiveFailures.get(exchangeSlug) ?? 0) + 1;
        this.consecutiveFailures.set(exchangeSlug, attempt);

        const delay = Math.min(
            this.respawnBaseDelayMs * 2 ** (attempt - 1),
            30_000,
        );

        const timer = setTimeout(() => {
            this.respawnTimers.delete(timer);

            // The exchange may have been stopped while the backoff was pending.
            if (
                this.events.shouldRespawn &&
                !this.events.shouldRespawn(exchangeSlug)
            ) {
                return;
            }

            const covered = new Set(
                this.snapshot()
                    .filter((worker) => worker.exchangeSlug === exchangeSlug)
                    .flatMap((worker) =>
                        worker.symbols.map((symbol) => symbol.cmcId),
                    ),
            );

            const missing = symbols.filter(
                (symbol) => !covered.has(symbol.cmcId),
            );

            if (missing.length === 0) return;

            this.startWorker(
                this.nextWorkerId(exchangeSlug),
                exchangeSlug,
                missing,
            );
        }, delay);

        this.respawnTimers.add(timer);
    }

    private post(workerId: string, message: WorkerCommand): void {
        this.workers.get(workerId)?.handle.postMessage(message);
    }

    private mergeSymbols(
        workerId: string,
        symbols: SymbolSubscription[],
        mode: "add" | "remove",
    ): void {
        const entry = this.workers.get(workerId);

        if (!entry) return;

        if (mode === "add") {
            const held = new Set(
                entry.snapshot.symbols.map((symbol) => symbol.cmcId),
            );

            for (const symbol of symbols) {
                if (!held.has(symbol.cmcId))
                    entry.snapshot.symbols.push(symbol);
            }

            this.events.onChanged?.();

            return;
        }

        const removing = new Set(symbols.map((symbol) => symbol.cmcId));
        entry.snapshot.symbols = entry.snapshot.symbols.filter(
            (symbol) => !removing.has(symbol.cmcId),
        );
        entry.books.forget([...removing]);
        this.events.onChanged?.();
    }
}
