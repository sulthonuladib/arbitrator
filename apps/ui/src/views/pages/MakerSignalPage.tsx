import type { PriceGapSignal } from "@arbitrator/lister/types";
import type { ExchangeSelect } from "@arbitrator/lister/types";

import { MakerSignalCard } from "../components/MakerSignalCard";
import {
    ExchangeFilter,
    RouteFilter,
    SIGNAL_ROUTES,
    type SignalRoute,
} from "./SignalPage";

/**
 * Freshness window for a leg: the lister drops a leg whose *older* side was
 * written longer ago than this. It is part of the WebSocket channel key, like
 * the route set.
 */
export const MAX_AGE_OPTIONS = [
    { key: "1m", label: "1 min", ms: 60_000 },
    { key: "5m", label: "5 min", ms: 5 * 60_000 },
    { key: "15m", label: "15 min", ms: 15 * 60_000 },
    { key: "1h", label: "1 hour", ms: 60 * 60_000 },
] as const;

export type MaxAge = (typeof MAX_AGE_OPTIONS)[number]["key"];

export const DEFAULT_MAX_AGE: MaxAge = "5m";

/** Lenient: an unknown or missing value falls back to the default window. */
export function parseMaxAge(value: unknown): MaxAge {
    const match = MAX_AGE_OPTIONS.find((option) => option.key === value);
    return match ? match.key : DEFAULT_MAX_AGE;
}

export function maxAgeMs(maxAge: MaxAge): number {
    return MAX_AGE_OPTIONS.find((option) => option.key === maxAge)!.ms;
}

export type MakerSignalQuery = {
    maxAge: MaxAge;
    /** Exchange slugs whose legs are hidden (either side). */
    hide: string[];
    /** Transfer routes to show; empty means all four. */
    routes: SignalRoute[];
};

export type MakerSignalsData =
    | { ok: true; signals: PriceGapSignal[] }
    | { ok: false; message: string };

/**
 * Filter chrome, mirroring `SignalControls`: `hide` is client-side only;
 * `maxAge` and `route` are subscription inputs sent to the socket on every
 * change and every reconnect. There is no sort control: the board always ranks
 * by gap, descending.
 */
export const MakerSignalControls = ({
    query,
    exchanges,
}: {
    query: MakerSignalQuery;
    exchanges: ExchangeSelect[];
}) => (
    <form
        id="maker-controls"
        hx-ws:send="true"
        hx-trigger="htmx:ws:after:connection from:#maker-live"
        onsubmit="return false"
        class="flex flex-wrap items-center gap-2"
    >
        <label class="select select-bordered w-48">
            <span class="label">Max age</span>
            <select name="maxAge" hx-ws:send="true">
                {MAX_AGE_OPTIONS.map((option) => (
                    <option
                        value={option.key}
                        selected={query.maxAge === option.key}
                    >
                        {option.label}
                    </option>
                ))}
            </select>
        </label>

        <ExchangeFilter
            hide={query.hide}
            exchanges={exchanges}
            countId="maker-hide-count"
        />

        <RouteFilter routes={query.routes} countId="maker-route-count" />

        <p class="ml-auto text-xs opacity-70">
            Last-price gaps for resting maker orders. Not executable size.
        </p>
    </form>
);

/**
 * Board body; `#maker-board` is the stable wrapper the stream replaces on a
 * membership change, and `#maker-list` is where new cards are appended.
 */
export const MakerSignalBoard = ({
    data,
    filtered = false,
}: {
    data: MakerSignalsData;
    filtered?: boolean;
}) => {
    if (!data.ok) {
        return (
            <div class="alert alert-error" role="alert">
                <div>
                    <p class="font-medium">Unable to load maker signals.</p>
                    <p class="text-sm opacity-80" safe>
                        {data.message}
                    </p>
                </div>
            </div>
        );
    }

    if (data.signals.length === 0) {
        return (
            <div class="py-16 text-center">
                <p class="font-medium">
                    {filtered
                        ? "No last-price gaps for this route"
                        : "No last-price gaps"}
                </p>
                <p class="mx-auto mt-1 max-w-prose text-sm opacity-60">
                    {filtered ? (
                        <>
                            Widen the route filter or the max age, or{" "}
                            <a href="/workers#tickers" class="link">
                                start more ticker workers
                            </a>
                            .
                        </>
                    ) : (
                        <>
                            <a href="/workers#tickers" class="link">
                                Start ticker workers on at least two exchanges
                            </a>{" "}
                            to compare last prices.
                        </>
                    )}
                </p>
            </div>
        );
    }

    return (
        <>
            <div
                id="maker-list"
                data-signal-list="true"
                class="grid grid-cols-1 gap-2 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-6 2xl:grid-cols-8"
            >
                {data.signals.map((signal) => (
                    <MakerSignalCard signal={signal} />
                ))}
            </div>
            {/* Shown by `maker-board.ts` when the local filters hide every card. */}
            <div id="maker-filter-empty" class="hidden py-16 text-center">
                <p class="font-medium">No maker signals for these filters</p>
                <p class="mx-auto mt-1 max-w-prose text-sm opacity-60">
                    Widen the exchange or route filter to see the board again.
                </p>
            </div>
        </>
    );
};

/** Whether a route selection is a strict subset (a filtered channel). */
export function isRouteFiltered(routes: SignalRoute[]): boolean {
    return routes.length > 0 && routes.length < SIGNAL_ROUTES.length;
}

/**
 * Full page. `#maker-live` owns the socket and wraps the controls (outside any
 * swap target) and `#maker-board`. The connect URL is the initial channel.
 */
export const MakerSignalPage = ({
    query,
    data,
    exchanges,
}: {
    query: MakerSignalQuery;
    data: MakerSignalsData;
    exchanges: ExchangeSelect[];
}) => {
    const params = new URLSearchParams({ maxAge: query.maxAge });
    if (isRouteFiltered(query.routes)) {
        for (const route of query.routes) params.append("route", route);
    }

    const wsAttributes: Record<string, string> = {
        "hx-ws:connect": `/maker-signals/ws?${params.toString()}`,
        "hx-swap": "none",
        "hx-trigger": "load",
    };

    return (
        <div class="flex flex-col gap-6">
            <section id="maker-signals" class="w-full">
                <div class="card w-full bg-base-100 shadow-xl">
                    <div class="card-body gap-4 p-4 sm:p-8">
                        <div id="maker-live" {...wsAttributes}>
                            <MakerSignalControls
                                query={query}
                                exchanges={exchanges}
                            />
                            <div class="mt-4" id="maker-board">
                                <MakerSignalBoard
                                    data={data}
                                    filtered={isRouteFiltered(query.routes)}
                                />
                            </div>
                        </div>
                    </div>
                </div>
            </section>
        </div>
    );
};
