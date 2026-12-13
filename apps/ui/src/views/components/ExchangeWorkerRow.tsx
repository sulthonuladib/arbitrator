import type { ExchangeSelect } from "@arbitrator/lister/types";

import { PlayIcon, StopIcon, XIcon } from "./icons";
import {
    tallyWorkerStates,
    WorkerStrip,
    type WorkerDetail,
    type WorkerStateCounts,
    type WorkerTally,
} from "./worker-state";

/**
 * Which orchestrator a row belongs to. The orderbook and ticker tables share
 * this row; ids, action URLs and the loading indicator differ per feed so both
 * tables can live on the same page.
 */
export type WorkerFeed = {
    /** Row/cell id prefix: `worker-row-<slug>`, `ticker-row-<slug>`. */
    idPrefix: string;
    /** Start/stop POST to `<actionBase>/<slug>/start|stop`. */
    actionBase: string;
    indicator: string;
    /** What a running worker streams, for the status reason. */
    streams: string;
};

export const ORDERBOOK_FEED: WorkerFeed = {
    idPrefix: "worker",
    actionBase: "/workers",
    indicator: "#workers-indicator",
    streams: "order books",
};

export const TICKER_FEED: WorkerFeed = {
    idPrefix: "ticker",
    actionBase: "/workers/tickers",
    indicator: "#tickers-indicator",
    streams: "last prices",
};

type Props = {
    feed?: WorkerFeed;
    exchange: ExchangeSelect;
    started: boolean;
    supported: boolean;
    /** Started but alone: nothing is arbitrageable until a second exchange joins. */
    waiting: boolean;
    workerCount: number;
    /** Desired subscription count reported by the orchestrator. */
    desired: number;
    /** Max subscriptions one worker may hold for this exchange. */
    capacity: number;
    symbolCount: number;
    states: WorkerStateCounts;
    expectedWorkers: number;
    workers: WorkerDetail[];
};

type StatusView = {
    label: string;
    className: string;
    /** Plain-language reason, so the badge never stands on colour alone. */
    reason: string;
};

function statusView(
    started: boolean,
    supported: boolean,
    waiting: boolean,
    streams: string,
): StatusView {
    if (!supported) {
        return {
            label: "No adapter",
            className: "badge badge-ghost badge-xs sm:badge-sm",
            reason: "No worker adapter is implemented for this exchange yet.",
        };
    }
    if (waiting) {
        return {
            label: "Waiting for pair",
            className: "badge badge-warning badge-soft badge-xs sm:badge-sm",
            reason: "Started, but idle until a second exchange is started.",
        };
    }
    if (started) {
        return {
            label: "Running",
            className: "badge badge-success badge-soft badge-xs sm:badge-sm",
            reason: `Streaming ${streams} for this exchange.`,
        };
    }
    return {
        label: "Stopped",
        className: "badge badge-outline badge-xs opacity-70 sm:badge-sm",
        reason: "Not started. Use Start to begin streaming.",
    };
}

/**
 * Status badge cell. The reason sits in the tooltip and the accessible name.
 * Below `sm` the connection tally rides along here, since its
 * own columns are hidden.
 */
export const WorkerStatusCell = ({
    slug,
    started,
    supported,
    waiting,
    tally,
    feed = ORDERBOOK_FEED,
}: {
    feed?: WorkerFeed;
    slug: string;
    started: boolean;
    supported: boolean;
    waiting: boolean;
    tally: WorkerTally;
}) => {
    const status = statusView(started, supported, waiting, feed.streams);
    const live = tally.connected + tally.reconnecting + tally.errored > 0;
    return (
        <td id={`${feed.idPrefix}-status-${slug}`}>
            <span
                class={`${status.className} whitespace-nowrap`}
                title={status.reason}
                safe
            >
                {status.label}
            </span>
            <span class="sr-only" safe>
                {status.reason}
            </span>
            {live ? (
                <p class="mt-1 text-xs tabular-nums text-base-content/70 sm:hidden">
                    <span class={tally.connected > 0 ? "text-success" : ""}>
                        {`${tally.connected} connected`}
                    </span>
                    {tally.reconnecting > 0 ? (
                        <span class="text-warning">{`, ${tally.reconnecting} reconnecting`}</span>
                    ) : null}
                    {tally.errored > 0 ? (
                        <span class="text-error">{`, ${tally.errored} errored`}</span>
                    ) : null}
                </p>
            ) : null}
        </td>
    );
};

/**
 * Live workers against the expected count (desired subscriptions divided by
 * per-worker capacity), with the per-worker strip underneath. The subscription
 * numbers behind the expectation live in the tooltip.
 */
export const WorkerCountsCell = ({
    slug,
    desired,
    capacity,
    workerCount,
    expectedWorkers,
    workers,
    feed = ORDERBOOK_FEED,
}: {
    feed?: WorkerFeed;
    slug: string;
    desired: number;
    capacity: number;
    workerCount: number;
    expectedWorkers: number;
    workers: WorkerDetail[];
}) => {
    const understaffed = expectedWorkers > 0 && workerCount < expectedWorkers;
    return (
        <td
            id={`${feed.idPrefix}-counts-${slug}`}
            class="hidden tabular-nums sm:table-cell"
            title={`${desired} subscriptions desired, ${capacity} per worker`}
        >
            {workerCount === 0 && expectedWorkers === 0 ? (
                <span class="text-base-content/25">
                    <span aria-hidden="true">–</span>
                    <span class="sr-only">No workers</span>
                </span>
            ) : (
                <>
                    <span
                        class={
                            understaffed
                                ? "font-semibold text-warning"
                                : "font-semibold"
                        }
                    >
                        {workerCount}
                    </span>
                    <span class="text-base-content/50">{` / ${expectedWorkers}`}</span>
                    <span class="sr-only">
                        {` workers live of ${expectedWorkers} expected, ${desired} subscriptions desired, ${capacity} per worker`}
                    </span>
                    <WorkerStrip workers={workers} expected={expectedWorkers} />
                </>
            )}
        </td>
    );
};

const TALLY_TONE = {
    connected: "text-success",
    reconnecting: "text-warning",
    errored: "text-error",
} as const;

/** One connection count. A zero fades back so only problems draw the eye. */
export const WorkerTallyCell = ({
    slug,
    kind,
    count,
    other = 0,
    idle,
    feed = ORDERBOOK_FEED,
}: {
    feed?: WorkerFeed;
    slug: string;
    kind: keyof typeof TALLY_TONE;
    count: number;
    other?: number;
    /** Nothing running and nothing expected: a dash instead of a zero. */
    idle: boolean;
}) => (
    <td
        id={`${feed.idPrefix}-${kind}-${slug}`}
        class="hidden text-right tabular-nums md:table-cell"
    >
        {idle ? (
            <span class="text-base-content/25">
                <span aria-hidden="true">–</span>
                <span class="sr-only">None</span>
            </span>
        ) : (
            <span
                class={`text-lg font-semibold ${count > 0 ? TALLY_TONE[kind] : "text-base-content/25"}`}
            >
                {count}
            </span>
        )}
        {other > 0 ? (
            <div
                class="text-xs text-base-content/50"
                title="Closed, disconnected or not reported yet"
            >
                {`+${other} idle`}
            </div>
        ) : null}
    </td>
);

/** Streaming-coins cell: the sum of this exchange's own workers' symbols. */
export const WorkerCoinsCell = ({
    slug,
    symbolCount,
    feed = ORDERBOOK_FEED,
}: {
    feed?: WorkerFeed;
    slug: string;
    symbolCount: number;
}) => (
    <td
        id={`${feed.idPrefix}-coins-${slug}`}
        class={`hidden text-right tabular-nums lg:table-cell ${symbolCount === 0 ? "text-base-content/25" : ""}`}
    >
        {symbolCount === 0 ? <span aria-hidden="true">–</span> : symbolCount}
        <span class="sr-only">{symbolCount === 0 ? "No coins" : " coins"}</span>
    </td>
);

/**
 * Start/stop cell. The buttons return the smallest changed fragment (`hx-swap`
 * is `none`, so the server's `<hx-partial>` does the row morph) and keep the
 * shared indicator because a start/stop round-trips to the orchestrator.
 */
export const WorkerActionCell = ({
    slug,
    name,
    started,
    supported,
    feed = ORDERBOOK_FEED,
}: {
    feed?: WorkerFeed;
    slug: string;
    name: string;
    started: boolean;
    supported: boolean;
}) => (
    <td id={`${feed.idPrefix}-action-${slug}`} class="text-right">
        {!supported ? (
            <button
                type="button"
                class="btn btn-outline btn-xs max-sm:btn-square sm:btn-sm"
                disabled
                title="No worker adapter implemented for this exchange"
                aria-label={`${name} has no worker adapter`}
            >
                <span class="sm:hidden">
                    <XIcon />
                </span>
                <span class="hidden sm:inline">Unsupported</span>
            </button>
        ) : started ? (
            <button
                type="button"
                class="btn btn-outline btn-xs btn-error max-sm:btn-square sm:btn-sm"
                hx-post={`${feed.actionBase}/${slug}/stop`}
                hx-swap="none"
                hx-indicator={feed.indicator}
                aria-label={`Stop ${name}`}
            >
                <StopIcon />
                <span class="hidden sm:inline">Stop</span>
            </button>
        ) : (
            <button
                type="button"
                class="btn btn-outline btn-xs btn-success max-sm:btn-square sm:btn-sm"
                hx-post={`${feed.actionBase}/${slug}/start`}
                hx-swap="none"
                hx-indicator={feed.indicator}
                aria-label={`Start ${name}`}
            >
                <PlayIcon />
                <span class="hidden sm:inline">Start</span>
            </button>
        )}
    </td>
);

/**
 * One exchange in the orchestrator table. Every dynamic cell carries a stable
 * id; the socket and the write endpoints morph the whole `<tr>` in place, so
 * row focus survives a push. The exchange cell is the row header
 * (`scope="row"`) and carries the logo, name, slug and base currency.
 */
export const ExchangeWorkerRow = ({
    feed = ORDERBOOK_FEED,
    exchange,
    started,
    supported,
    waiting,
    workerCount,
    desired,
    capacity,
    symbolCount,
    states,
    expectedWorkers,
    workers,
}: Props) => {
    const tally = tallyWorkerStates(states);
    const idle =
        workerCount === 0 && expectedWorkers === 0 && tally.errored === 0;
    return (
        <tr id={`${feed.idPrefix}-row-${exchange.slug}`}>
            <th scope="row" class="font-normal">
                <div class="flex items-center gap-3">
                    <div class="avatar shrink-0">
                        <div class="mask mask-circle size-8">
                            {/* decorative: the exchange name sits next to it */}
                            <img src={exchange.logo} alt="" loading="lazy" />
                        </div>
                    </div>
                    <div class="min-w-0">
                        <div class="truncate font-medium" safe>
                            {exchange.name}
                        </div>
                        <div
                            class="text-xs uppercase text-base-content/50"
                            safe
                        >
                            {exchange.baseCurrency}
                        </div>
                    </div>
                </div>
            </th>
            <WorkerStatusCell
                feed={feed}
                slug={exchange.slug}
                started={started}
                supported={supported}
                waiting={waiting}
                tally={tally}
            />
            <WorkerCountsCell
                feed={feed}
                slug={exchange.slug}
                desired={desired}
                capacity={capacity}
                workerCount={workerCount}
                expectedWorkers={expectedWorkers}
                workers={workers}
            />
            <WorkerTallyCell
                feed={feed}
                slug={exchange.slug}
                kind="connected"
                idle={idle}
                count={tally.connected}
            />
            <WorkerTallyCell
                feed={feed}
                slug={exchange.slug}
                kind="reconnecting"
                idle={idle}
                count={tally.reconnecting}
                other={tally.other}
            />
            <WorkerTallyCell
                feed={feed}
                slug={exchange.slug}
                kind="errored"
                idle={idle}
                count={tally.errored}
            />
            <WorkerCoinsCell
                feed={feed}
                slug={exchange.slug}
                symbolCount={symbolCount}
            />
            <WorkerActionCell
                feed={feed}
                slug={exchange.slug}
                name={exchange.name}
                started={started}
                supported={supported}
            />
        </tr>
    );
};
