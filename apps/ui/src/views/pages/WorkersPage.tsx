import type { OrchestratorStatus } from "@arbitrator/contracts";
import type { ExchangeSelect } from "@arbitrator/lister/types";

import { ExchangeWorkerRow } from "../components/ExchangeWorkerRow";
import { PlayIcon, RefreshIcon, StopIcon } from "../components/icons";
import { countWorkerStates } from "../components/worker-state";

/** Shared sender snapshot; the single source of truth lives in contracts. */
export type SenderStatus = OrchestratorStatus;

export type WorkersData =
    | { ok: true; status: SenderStatus; exchanges: ExchangeSelect[] }
    | { ok: false; message: string };

/**
 * Derive the props for one exchange's row from the current status. Every number
 * here is scoped to a single exchange; there is deliberately no aggregate.
 */
export function workerRowProps(status: SenderStatus, exchange: ExchangeSelect) {
    const own = status.workers.filter(
        (worker) => worker.exchangeSlug === exchange.slug,
    );

    const states = countWorkerStates(own);
    states.exited =
        (states.exited ?? 0) + (status.failures[exchange.slug] ?? 0);

    const desired = status.desired[exchange.slug] ?? 0;
    const capacity = status.capacity[exchange.slug] ?? 0;

    const expectedWorkers =
        capacity > 0 && desired > 0 ? Math.ceil(desired / capacity) : 0;

    const started = status.started.includes(exchange.slug);

    return {
        exchange,
        started,
        supported: status.supported.includes(exchange.slug),
        /** Alone: started but idle until a second exchange joins. */
        waiting: started && status.started.length < 2,
        workerCount: own.length,
        desired,
        capacity,
        symbolCount: own.reduce(
            (total, worker) => total + worker.symbols.length,
            0,
        ),
        states,
        expectedWorkers,
        workers: own.map((worker) => ({
            id: worker.id,
            state: worker.state,
            symbolCount: worker.symbols.length,
        })),
    };
}

/**
 * The single row renderer. The page and every push/write fragment call this, so
 * the server-rendered row and the pushed row are byte-identical.
 */
export function renderWorkerRow(
    status: SenderStatus,
    exchange: ExchangeSelect,
): string {
    return String(<ExchangeWorkerRow {...workerRowProps(status, exchange)} />);
}

/** Wrap a rendered row in the `<hx-partial>` that morphs it in place. */
export function wrapWorkerRowPartial(slug: string, html: string): string {
    return `<hx-partial hx-target="#worker-row-${slug}" hx-swap="outerMorph">${html}</hx-partial>`;
}

/**
 * Toolbar for the bulk actions. The buttons submit the enclosing
 * `#workers-bulk-form` so htmx serialises every checked `slugs` input into one
 * POST. `workers-selection.ts` keeps the count, select-all and disabled state
 * in sync across row morphs; without JS the form still posts checked boxes.
 */
const WorkersBulkBar = () => (
    <div class="flex flex-wrap items-center justify-between gap-2">
        <div class="flex flex-wrap items-center gap-2">
            <span class="text-sm text-base-content/70">
                <span
                    data-worker-selected-count="true"
                    class="font-medium tabular-nums"
                >
                    0
                </span>
                {" selected"}
            </span>
            <button
                type="button"
                class="btn btn-outline btn-success btn-xs sm:btn-sm"
                data-worker-bulk-start="true"
                hx-post="/workers/start-batch"
                hx-include="#workers-bulk-form"
                hx-swap="none"
                hx-indicator="#workers-indicator"
                aria-label="Start selected exchanges"
            >
                <PlayIcon />
                <span class="hidden sm:inline">Start selected</span>
                <span class="sm:hidden">Start</span>
            </button>
            <button
                type="button"
                class="btn btn-outline btn-error btn-xs sm:btn-sm"
                data-worker-bulk-stop="true"
                hx-post="/workers/stop-batch"
                hx-include="#workers-bulk-form"
                hx-swap="none"
                hx-indicator="#workers-indicator"
                aria-label="Stop selected exchanges"
            >
                <StopIcon />
                <span class="hidden sm:inline">Stop selected</span>
                <span class="sm:hidden">Stop</span>
            </button>
        </div>
        <p class="text-xs text-base-content/50">
            Check exchanges to start or stop them together.
        </p>
    </div>
);

const WorkersTable = ({
    status,
    exchanges,
}: {
    status: SenderStatus;
    exchanges: ExchangeSelect[];
}) => {
    const hasSelectable = exchanges.some((exchange) =>
        status.supported.includes(exchange.slug),
    );

    return (
        <div class="w-full overflow-x-auto">
            <table class="table w-full table-pin-rows [&_td]:px-2 [&_th]:px-2 sm:[&_td]:px-3 sm:[&_th]:px-3">
                <caption class="sr-only">
                    Orderbook workers, one row per exchange: selectable
                    checkbox, exchange, status, live workers against the
                    expected count, connected, reconnecting and errored workers,
                    and the number of coins streamed.
                </caption>
                <thead>
                    <tr>
                        <th scope="col" class="w-8 pr-0">
                            <input
                                type="checkbox"
                                class="checkbox checkbox-xs"
                                data-worker-select-all="true"
                                disabled={!hasSelectable}
                                aria-label="Select all startable exchanges"
                            />
                        </th>
                        <th scope="col">Exchange</th>
                        <th scope="col">Status</th>
                        <th scope="col" class="hidden sm:table-cell">
                            Workers
                        </th>
                        <th scope="col" class="hidden text-right md:table-cell">
                            Connected
                        </th>
                        <th scope="col" class="hidden text-right md:table-cell">
                            Reconnecting
                        </th>
                        <th scope="col" class="hidden text-right md:table-cell">
                            Errored
                        </th>
                        <th scope="col" class="hidden text-right lg:table-cell">
                            Coins
                        </th>
                        <th scope="col" class="text-right">
                            <span class="sr-only">Action</span>
                        </th>
                    </tr>
                </thead>
                <tbody id="workers-tbody">
                    {exchanges.length > 0 ? (
                        exchanges.map((exchange) =>
                            renderWorkerRow(status, exchange),
                        )
                    ) : (
                        <tr>
                            <td colspan="9" class="py-16 text-center">
                                <p class="font-medium">No exchanges yet</p>
                                <p class="mx-auto mt-1 max-w-prose text-sm opacity-60">
                                    <a href="/markets" class="link">
                                        Add an exchange
                                    </a>{" "}
                                    to get started.
                                </p>
                            </td>
                        </tr>
                    )}
                </tbody>
            </table>
        </div>
    );
};

/**
 * The swap unit for an explicit refresh (`GET /workers/list`). Start/stop and
 * recompute never swap the list: their POSTs return only the changed rows as
 * `<hx-partial>` fragments. The steady state never polls: `#workers-live` owns
 * a WebSocket and the server pushes only the rows that changed. The error card
 * keeps a slow retry poll so a downed sender recovers without a manual refresh.
 */
export const WorkersResults = ({ data }: { data: WorkersData }) => {
    if (!data.ok) {
        return (
            <div
                id="workers-results"
                hx-get="/workers/list"
                hx-trigger="every 10s"
                hx-target="#workers-results"
                hx-swap="outerHTML"
                class="flex flex-col gap-4"
            >
                <div class="alert alert-error" role="alert">
                    <div>
                        <p class="font-medium">
                            Unable to reach the orchestrator.
                        </p>
                        <p class="text-sm opacity-80" safe>
                            {data.message}
                        </p>
                    </div>
                </div>
            </div>
        );
    }

    return (
        <div id="workers-results" class="flex flex-col gap-4">
            <form id="workers-bulk-form" class="flex flex-col gap-3">
                <WorkersBulkBar />
                <WorkersTable status={data.status} exchanges={data.exchanges} />
            </form>
        </div>
    );
};

/**
 * Static chrome: the header and refresh button stay put while the results swap.
 * `#workers-indicator` is shared by the refresh and every row's action button.
 * `#workers-live` owns the socket; only changed rows are pushed as partials, so
 * row buttons keep focus across pushes. Recompute, start and stop are
 * fire-and-forget for the main swap (`hx-swap="none"`); their server response is
 * a row partial.
 */
export const WorkersPage = ({ data }: { data: WorkersData }) => {
    const wsAttributes = {
        "hx-ws:connect": "/workers/ws",
        "hx-target": "#workers-results",
        "hx-swap": "none",
        "hx-trigger": "load",
        "hx-on:htmx:ws:after:connection":
            "document.getElementById('workers-live-on')?.classList.remove('hidden');document.getElementById('workers-live-off')?.classList.add('hidden');const s=document.getElementById('workers-live-status');if(s)s.textContent='Worker status connection is live.'",
        "hx-on:htmx:ws:close":
            "document.getElementById('workers-live-on')?.classList.add('hidden');document.getElementById('workers-live-off')?.classList.remove('hidden');const s=document.getElementById('workers-live-status');if(s)s.textContent='Worker status connection lost. Reconnecting.'",
        "hx-on:htmx:ws:after:message:incoming":
            "document.getElementById('workers-updated')&&(document.getElementById('workers-updated').textContent='Updated '+new Date().toLocaleTimeString())",
    };

    return (
        <div class="flex flex-col gap-6">
            <section id="workers-list" class="w-full">
                <div class="card w-full bg-base-100 shadow-sm">
                    <div class="card-body gap-4 p-3 sm:p-6">
                        <header class="flex flex-wrap items-center justify-between gap-3">
                            <p
                                id="workers-live-status"
                                role="status"
                                class="sr-only"
                            >
                                Connecting to the worker status stream.
                            </p>
                            <div class="flex items-center gap-2">
                                <span
                                    id="workers-live-off"
                                    class="badge badge-ghost badge-sm"
                                >
                                    Connecting…
                                </span>
                                <span
                                    id="workers-live-on"
                                    class="badge badge-success badge-soft badge-sm hidden"
                                >
                                    Live
                                </span>
                                <span
                                    id="workers-updated"
                                    class="text-xs tabular-nums text-base-content/60"
                                ></span>
                            </div>
                            <div class="flex items-center gap-2">
                                <span
                                    id="workers-indicator"
                                    class="htmx-indicator loading loading-spinner loading-sm"
                                ></span>
                                <button
                                    type="button"
                                    class="btn btn-ghost btn-sm"
                                    hx-get="/workers/list"
                                    hx-target="#workers-results"
                                    hx-swap="outerHTML"
                                    hx-indicator="#workers-indicator"
                                    aria-label="Refresh worker status"
                                >
                                    <RefreshIcon /> Refresh
                                </button>
                                <button
                                    type="button"
                                    class="btn btn-ghost btn-sm"
                                    hx-post="/workers/reconcile"
                                    hx-swap="none"
                                    hx-indicator="#workers-indicator"
                                    title="Re-read metadata from the lister and re-pack workers"
                                    aria-label="Recompute workers from current metadata"
                                >
                                    Recompute
                                </button>
                            </div>
                        </header>
                        <div id="workers-live" {...wsAttributes}>
                            <WorkersResults data={data} />
                        </div>
                    </div>
                </div>
            </section>
        </div>
    );
};
