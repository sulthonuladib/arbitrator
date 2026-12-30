import type { WorkerEvent, WorkerState } from "@arbitrator/contracts";

/**
 * A connection that is back within this time keeps its books. Some exchanges
 * push only changes, so a quiet coin has no new book right after a reconnect;
 * the few seconds it may have missed are fetched again by the worker.
 */
const BRIDGE_MS = 10_000;

const CONNECTED = new Set<WorkerState>(["connected", "reconnected"]);

export type LiveBook = { cmcId: number; at: number };

/**
 * Which coins of one worker have a book that follows the exchange. A coin has
 * one from its first published book until its subscription fails or its
 * connection is lost for longer than a normal reconnect.
 */
export class WorkerBooks {
    /** cmcId -> when its newest book was published. */
    private readonly publishedAt = new Map<number, number>();
    private up = false;
    private downAt: number | undefined;

    /** Take in what the worker reports. `held` are the coins assigned to it. */
    handle(
        event: WorkerEvent,
        held: readonly { cmcId: number }[],
        now: number,
    ): void {
        if (event.type === "state") {
            this.setUp(
                CONNECTED.has(event.state) || event.partial === true,
                now,
            );
        }

        if (event.type === "stalled") this.forget(event.cmcIds);

        if (event.type === "published") {
            const cmcIds = new Set(held.map((symbol) => symbol.cmcId));

            for (const { cmcId, at } of event.books) {
                // It may have been unassigned since the book was published.
                if (cmcIds.has(cmcId)) this.publishedAt.set(cmcId, at);
            }
        }
    }

    forget(cmcIds: readonly number[]): void {
        for (const cmcId of cmcIds) this.publishedAt.delete(cmcId);
    }

    /** The books that are up to date now; none while the connection is down. */
    list(): LiveBook[] {
        if (!this.up) return [];

        return [...this.publishedAt].map(([cmcId, at]) => ({ cmcId, at }));
    }

    private setUp(up: boolean, now: number): void {
        if (up === this.up) return;
        this.up = up;

        if (!up) {
            this.downAt = now;

            return;
        }

        // Away too long: only books published from now on can be trusted.
        if (this.downAt !== undefined && now - this.downAt > BRIDGE_MS) {
            this.publishedAt.clear();
        }
    }
}
