/**
 * How the UI names each worker state. Socket states come from the worker's own
 * `state` messages; `exited` is the process/thread dying, reported by the pool.
 * `reconnected` folds into "open"; a worker that hasn't reported yet is
 * "unknown". Colour is redundant — the label carries the meaning, and every
 * health badge prints the count next to the state name.
 */
export const WORKER_STATE_VIEW = new Map([
    ["connected", { label: "open", className: "badge-success" }],
    ["reconnecting", { label: "reconnecting", className: "badge-warning" }],
    ["error", { label: "errored", className: "badge-error" }],
    ["exited", { label: "exited", className: "badge-neutral" }],
    ["closed", { label: "closed", className: "badge-outline" }],
    ["disconnected", { label: "disconnected", className: "badge-ghost" }],
    ["unknown", { label: "unknown", className: "badge-ghost" }],
]);

export const WORKER_STATE_ORDER = [
    "connected",
    "reconnecting",
    "error",
    "exited",
    "closed",
    "disconnected",
    "unknown",
] as const;

export type WorkerStateCounts = Record<string, number>;

/** One live worker as shown under its exchange. */
export type WorkerDetail = {
    id: string;
    state?: string;
    symbolCount: number;
};

export function normalizeState(state: string | undefined): string {
    if (state === undefined) return "unknown";

    if (state === "reconnected") return "connected";

    return state;
}

/** Human label for a raw (or missing) worker state. */
export function workerStateLabel(state: string | undefined): string {
    const normalized = normalizeState(state);

    return WORKER_STATE_VIEW.get(normalized)?.label ?? normalized;
}

export function countWorkerStates(
    workers: Array<{ state?: string }>,
): WorkerStateCounts {
    const counts: WorkerStateCounts = Object.fromEntries(
        WORKER_STATE_ORDER.map((state) => [state, 0]),
    );

    for (const worker of workers) {
        const key = normalizeState(worker.state);
        counts[key] = (counts[key] ?? 0) + 1;
    }

    return counts;
}

/** The three numbers the workers table shows per exchange. */
export type WorkerTally = {
    connected: number;
    reconnecting: number;
    /** Socket errors plus workers whose process exited. */
    errored: number;
    /** Closed, disconnected or not reported yet. */
    other: number;
};

export function tallyWorkerStates(states: WorkerStateCounts): WorkerTally {
    const n = (key: string) => states[key] ?? 0;

    return {
        connected: n("connected"),
        reconnecting: n("reconnecting"),
        errored: n("error") + n("exited"),
        other: n("closed") + n("disconnected") + n("unknown"),
    };
}

const STRIP_COLOR = new Map([
    ["connected", "bg-success"],
    ["reconnecting", "bg-warning"],
    ["error", "bg-error"],
    ["exited", "bg-error"],
]);

/**
 * One segment per worker, ordered by state, plus an empty segment for each
 * expected worker that is not running. Decorative: the counts next to it carry
 * the meaning.
 */
export const WorkerStrip = ({
    workers,
    expected,
}: {
    workers: WorkerDetail[];
    expected: number;
}) => {
    const order = new Map<string, number>(
        WORKER_STATE_ORDER.map((state, index) => [state, index]),
    );

    const states = workers
        .map((worker) => normalizeState(worker.state))
        .sort((a, b) => (order.get(a) ?? 99) - (order.get(b) ?? 99));

    const missing = Math.max(0, expected - states.length);

    if (states.length + missing === 0) return "";

    return (
        <div class="mt-1.5 flex h-1.5 w-28 gap-px" aria-hidden="true">
            {states.map((state) => (
                <span
                    class={`flex-1 rounded-full ${STRIP_COLOR.get(state) ?? "bg-base-content/40"}`}
                ></span>
            ))}
            {Array.from({ length: missing }, () => (
                <span class="flex-1 rounded-full bg-base-content/15"></span>
            ))}
        </div>
    );
};
