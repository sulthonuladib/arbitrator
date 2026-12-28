/**
 * The signals page as its URL describes it: one to four lists side by side,
 * each with its own filters. The server parses the URL and the browser scripts
 * write it, so this module stays free of server and DOM imports.
 */

export type SignalOrderBy = "profitPercentage" | "profitVolume";

export const DEFAULT_ORDER_BY: SignalOrderBy = "profitPercentage";

export const SIGNAL_ROUTES = [
    { key: "idr-usdt", letter: "A", label: "IDR → USDT" },
    { key: "usdt-idr", letter: "B", label: "USDT → IDR" },
    { key: "usdt-usdt", letter: "C", label: "USDT → USDT" },
    // Only reachable once two IDR-quoted venues (Indodax + Pintu) are started.
    { key: "idr-idr", letter: "D", label: "IDR → IDR" },
] as const;

export type SignalRoute = (typeof SIGNAL_ROUTES)[number]["key"];

export type SignalPane = {
    orderBy: SignalOrderBy;
    /** Exchange slugs whose signals are hidden (either leg). */
    hide: string[];
    /** Transfer routes to show; empty means all four. */
    routes: SignalRoute[];
    /** Width relative to the other panes. */
    size: number;
    /** Whether this pane is left out of the alarm. */
    muted: boolean;
};

export const MAX_PANES = 4;
export const DEFAULT_SIZE = 50;

/** What `/signals` opens with: the routes through IDR, and C beside them. */
export const DEFAULT_PANES: SignalPane[] = [
    {
        orderBy: DEFAULT_ORDER_BY,
        hide: [],
        routes: ["idr-usdt", "usdt-idr", "idr-idr"],
        size: DEFAULT_SIZE,
        muted: false,
    },
    {
        orderBy: DEFAULT_ORDER_BY,
        hide: [],
        routes: ["usdt-usdt"],
        size: DEFAULT_SIZE,
        muted: false,
    },
];

const SIGNAL_ROUTE_KEYS: readonly string[] = SIGNAL_ROUTES.map(
    (route) => route.key,
);

/** Whether `value` names one of the four transfer routes. */
export function isSignalRoute(value: string): value is SignalRoute {
    return SIGNAL_ROUTE_KEYS.includes(value);
}

export function isSignalOrderBy(
    value: string | null | undefined,
): value is SignalOrderBy {
    return value === "profitPercentage" || value === "profitVolume";
}

export function parseRoutes(values: string[]): SignalRoute[] {
    const selected = new Set(values.filter(isSignalRoute));

    return SIGNAL_ROUTES.values()
        .map((route) => route.key)
        .filter((key) => selected.has(key))
        .toArray();
}

/** `parseRoutes`, with all four routes canonicalised to "no filter". */
export function routeFilter(values: string[]): SignalRoute[] {
    const routes = parseRoutes(values);

    return routes.length === SIGNAL_ROUTES.length ? [] : routes;
}

/** Names the stream of signals a list shows; the same lists share one. */
export function channelOf({
    orderBy,
    routes,
}: Pick<SignalPane, "orderBy" | "routes">): string {
    return `${orderBy}|${routes.length === 0 ? "*" : routes.join(",")}`;
}

/** The first pane keeps the plain param names, so older links still work. */
function paramName(name: string, index: number): string {
    return index === 0 ? name : `${name}${index + 1}`;
}

function parseSize(value: string | null): number {
    const size = Number(value);

    return Number.isInteger(size) && size > 0 && size <= 1000
        ? size
        : DEFAULT_SIZE;
}

/** Lenient: a bad value falls back to its default instead of failing. */
export function parsePanes(params: URLSearchParams): SignalPane[] {
    if (params.size === 0) return DEFAULT_PANES;

    const requested = Number(params.get("panes"));

    const count = Number.isInteger(requested)
        ? Math.min(MAX_PANES, Math.max(1, requested))
        : 1;

    return Array.from({ length: count }, (_, index) => {
        const orderBy = params.get(paramName("orderBy", index));

        return {
            orderBy: isSignalOrderBy(orderBy) ? orderBy : DEFAULT_ORDER_BY,
            hide: params.getAll(paramName("hide", index)),
            routes: routeFilter(params.getAll(paramName("route", index))),
            // A lone list has no divider and no alarm toggle of its own.
            size:
                count > 1
                    ? parseSize(params.get(paramName("size", index)))
                    : DEFAULT_SIZE,
            muted: count > 1 && params.get(paramName("mute", index)) === "1",
        };
    });
}

/**
 * The inverse of `parsePanes`. The number of lists is always there, because an
 * empty query means `DEFAULT_PANES`; other defaults are left out.
 */
export function paneParams(panes: SignalPane[]): URLSearchParams {
    const params = new URLSearchParams({ panes: String(panes.length) });

    for (const [index, pane] of panes.entries()) {
        if (pane.orderBy !== DEFAULT_ORDER_BY)
            params.set(paramName("orderBy", index), pane.orderBy);

        for (const slug of [...pane.hide].sort())
            params.append(paramName("hide", index), slug);

        for (const route of pane.routes)
            params.append(paramName("route", index), route);

        if (panes.length === 1) continue;

        if (pane.size !== DEFAULT_SIZE)
            params.set(paramName("size", index), String(pane.size));

        if (pane.muted) params.set(paramName("mute", index), "1");
    }

    return params;
}

const evenly = (panes: SignalPane[]): SignalPane[] =>
    panes.map((pane) => ({ ...pane, size: DEFAULT_SIZE }));

/**
 * Split off one more pane. It copies the last one's sort and hidden exchanges,
 * and takes the routes that no pane shows yet: splitting an A/B/D list gives C.
 */
export function addPane(panes: SignalPane[]): SignalPane[] {
    const last = panes.at(-1);

    if (!last || panes.length >= MAX_PANES) return panes;

    const shown = new Set(panes.flatMap((pane) => pane.routes));
    const showsAll = panes.some((pane) => pane.routes.length === 0);

    const routes = SIGNAL_ROUTES.values()
        .map((route) => route.key)
        .filter((key) => !showsAll && !shown.has(key))
        .toArray();

    return evenly([...panes, { ...last, routes, muted: false }]);
}

/** Close one pane; the last one always stays. */
export function closePane(panes: SignalPane[], index: number): SignalPane[] {
    if (panes.length === 1) return panes;

    return evenly(panes.filter((_, position) => position !== index));
}

/** Share the width of two neighbours, keeping their sum. */
export function resizePair(
    [before, after]: [number, number],
    share: number,
    /** Smallest share that either is left with. */
    minShare = 0.2,
): [number, number] {
    const total = before + after;
    const least = Math.min(0.5, minShare);
    const clamped = Math.min(1 - least, Math.max(least, share));
    const next = Math.round(total * clamped);

    return [next, total - next];
}
