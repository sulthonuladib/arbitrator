import type { OrchestratorStatus } from "@arbitrator/contracts";
import type { ExchangeSelect } from "@arbitrator/lister/types";

import {
    ExchangeWorkerRow,
    ORDERBOOK_FEED,
    TICKER_FEED,
    type WorkerFeed,
} from "../components/ExchangeWorkerRow";
import { RefreshIcon } from "../components/icons";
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
    feed: WorkerFeed = ORDERBOOK_FEED,
): string {
    return String(
        <ExchangeWorkerRow feed={feed} {...workerRowProps(status, exchange)} />,
    );
}

/** Wrap a rendered row in the `<hx-partial>` that morphs it in place. */
export function wrapWorkerRowPartial(
    slug: string,
    html: string,
    feed: WorkerFeed = ORDERBOOK_FEED,
): string {
    return `<hx-partial hx-target="#${feed.idPrefix}-row-${slug}" hx-swap="outerMorph">${html}</hx-partial>`;
}

/** Section id base: `workers-*` for order books, `tickers-*` for tickers. */
const sectionName = (feed: WorkerFeed) => `${feed.idPrefix}s`;

const WorkersTable = ({
    feed,
    status,
    exchanges,
}: {
    feed: WorkerFeed;
    status: SenderStatus;
    exchanges: ExchangeSelect[];
}) => (
    <div class="w-full overflow-x-auto">
        <table class="table w-full table-pin-rows [&_td]:px-2 [&_th]:px-2 sm:[&_td]:px-3 sm:[&_th]:px-3">
            <caption class="sr-only">
                {feed === TICKER_FEED ? "Ticker" : "Orderbook"} workers, one row
                per exchange: status, live workers against the expected count,
                connected, reconnecting and errored workers, and the number of
                coins streamed.
            </caption>
            <thead>
                <tr>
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
            <tbody id={`${sectionName(feed)}-tbody`}>
                {exchanges.length > 0 ? (
                    exchanges.map((exchange) =>
                        renderWorkerRow(status, exchange, feed),
                    )
                ) : (
                    <tr>
                        <td colspan="8" class="py-16 text-center">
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

/**
 * The swap unit for an explicit refresh (`GET /workers/list`). Start/stop and
 * recompute never swap the list: their POSTs return only the changed rows as
 * `<hx-partial>` fragments. The steady state never polls: `#workers-live` owns
 * a WebSocket and the server pushes only the rows that changed. The error card
 * keeps a slow retry poll so a downed sender recovers without a manual refresh.
 */
export const WorkersResults = ({
    data,
    feed = ORDERBOOK_FEED,
}: {
    data: WorkersData;
    feed?: WorkerFeed;
}) => {
    const name = sectionName(feed);
    if (!data.ok) {
        return (
            <div
                id={`${name}-results`}
                hx-get={`${feed.actionBase}/list`}
                hx-trigger="every 10s"
                hx-target={`#${name}-results`}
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
        <div id={`${name}-results`} class="flex flex-col gap-4">
            <WorkersTable
                feed={feed}
                status={data.status}
                exchanges={data.exchanges}
            />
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
const WorkerFeedSection = ({
    feed,
    data,
    title,
    description,
}: {
    feed: WorkerFeed;
    data: WorkersData;
    title: string;
    description: string;
}) => {
    const name = sectionName(feed);
    const wsAttributes: Record<string, string> = {
        "hx-ws:connect": `${feed.actionBase}/ws`,
        "hx-target": `#${name}-results`,
        "hx-swap": "none",
        "hx-trigger": "load",
        "hx-on:htmx:ws:after:connection": `document.getElementById('${name}-live-on')?.classList.remove('hidden');document.getElementById('${name}-live-off')?.classList.add('hidden');const s=document.getElementById('${name}-live-status');if(s)s.textContent='${title} status connection is live.'`,
        "hx-on:htmx:ws:close": `document.getElementById('${name}-live-on')?.classList.add('hidden');document.getElementById('${name}-live-off')?.classList.remove('hidden');const s=document.getElementById('${name}-live-status');if(s)s.textContent='${title} status connection lost. Reconnecting.'`,
        "hx-on:htmx:ws:after:message:incoming": `document.getElementById('${name}-updated')&&(document.getElementById('${name}-updated').textContent='Updated '+new Date().toLocaleTimeString())`,
    };

    return (
        <section
            id={`${name}-list`}
            class="w-full scroll-mt-20"
            aria-labelledby={`${name}-heading`}
        >
            <div class="card w-full bg-base-100 shadow-sm">
                <div class="card-body gap-4 p-3 sm:p-6">
                    <header class="flex flex-wrap items-center justify-between gap-3">
                        <div class="min-w-0">
                            <h2
                                id={`${name}-heading`}
                                class="text-base font-semibold"
                                safe
                            >
                                {title}
                            </h2>
                            <p class="text-xs text-base-content/60" safe>
                                {description}
                            </p>
                        </div>
                        <p
                            id={`${name}-live-status`}
                            role="status"
                            class="sr-only"
                        >
                            {`Connecting to the ${title.toLowerCase()} status stream.`}
                        </p>
                        <div class="flex items-center gap-2">
                            <span
                                id={`${name}-live-off`}
                                class="badge badge-ghost badge-sm"
                            >
                                Connecting…
                            </span>
                            <span
                                id={`${name}-live-on`}
                                class="badge badge-success badge-soft badge-sm hidden"
                            >
                                Live
                            </span>
                            <span
                                id={`${name}-updated`}
                                class="text-xs tabular-nums text-base-content/60"
                            ></span>
                        </div>
                        <div class="flex items-center gap-2">
                            <span
                                id={`${name}-indicator`}
                                class="htmx-indicator loading loading-spinner loading-sm"
                            ></span>
                            <button
                                type="button"
                                class="btn btn-ghost btn-sm"
                                hx-get={`${feed.actionBase}/list`}
                                hx-target={`#${name}-results`}
                                hx-swap="outerHTML"
                                hx-indicator={feed.indicator}
                                aria-label={`Refresh ${title.toLowerCase()} status`}
                            >
                                <RefreshIcon /> Refresh
                            </button>
                            <button
                                type="button"
                                class="btn btn-ghost btn-sm"
                                hx-post={`${feed.actionBase}/reconcile`}
                                hx-swap="none"
                                hx-indicator={feed.indicator}
                                title="Re-read metadata from the lister and re-pack workers"
                                aria-label={`Recompute ${title.toLowerCase()} from current metadata`}
                            >
                                Recompute
                            </button>
                        </div>
                    </header>
                    <div id={`${name}-live`} {...wsAttributes}>
                        <WorkersResults data={data} feed={feed} />
                    </div>
                </div>
            </div>
        </section>
    );
};

/**
 * Two orchestrators, two tables. Order books feed `/signals`; tickers (last
 * prices) feed `/maker-signals`. Each section has its own socket
 * (`/workers/ws`, `/workers/tickers/ws`) fed by its own sender stream, and its
 * own refresh/recompute/start/stop endpoints.
 */
export const WorkersPage = ({
    data,
    tickers,
}: {
    data: WorkersData;
    tickers: WorkersData;
}) => (
    <div class="flex flex-col gap-6">
        <WorkerFeedSection
            feed={ORDERBOOK_FEED}
            data={data}
            title="Orderbook workers"
            description="Order book depth for the signal board."
        />
        {/* `#tickers` is the anchor the maker board's empty state links to. */}
        <div id="tickers" class="scroll-mt-20">
            <WorkerFeedSection
                feed={TICKER_FEED}
                data={tickers}
                title="Ticker workers"
                description="Last prices for the maker signal board."
            />
        </div>
    </div>
);
