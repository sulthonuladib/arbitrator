import {
    DEFAULT_ORDER_BY,
    DEFAULT_SIZE,
    isSignalOrderBy,
    paneParams,
    parseMinimumProfit,
    parseVolume,
    routeFilter,
    type SignalPane,
} from "../../src/views/pages/signal-panes";

/** Fired on `document` once every list's hide/sort state is on the DOM. */
export const BOARD_APPLIED_EVENT = "signal-board:applied";

/** Fired on a pane, and bubbling, after its cards were drawn or updated. */
export const BOARD_REFRESH_EVENT = "signal-board:refresh";

export type BoardRefreshDetail = {
    /** Whether new signals came in, rather than the same ones redrawn. */
    live: boolean;
};

/** The visually first card, i.e. the highest-ranked one after filtering. */
export type BoardTop = {
    /** The API's profit ratio: `(sell - buy) / buy`, so 0.0125 is 1.25%. */
    profitPercentage: number;
};

export type BoardAppliedDetail = {
    /** The best first card of the lists that are not muted. */
    top: BoardTop | null;
};

/** The lists on the page, in order; none on other pages. */
export function paneElements(): HTMLElement[] {
    return Array.from(
        document.querySelectorAll<HTMLElement>("[data-signal-pane]"),
    );
}

/** A pane's filters, which sit in the navbar. */
export function paneControls(pane: HTMLElement): HTMLElement | null {
    return document.getElementById(pane.dataset.signalPane ?? "");
}

function checkedValues(controls: HTMLElement | null, name: string): string[] {
    return Array.from(
        controls?.querySelectorAll<HTMLInputElement>(
            `input[name="${name}"]:checked`,
        ) ?? [],
    ).map((input) => input.value);
}

function selectedValue(
    controls: HTMLElement | null,
    name: string,
): string | undefined {
    return controls?.querySelector<HTMLSelectElement>(`select[name="${name}"]`)
        ?.value;
}

/** The controls are the only state, so a pane is always read back from them. */
export function readPane(pane: HTMLElement): SignalPane {
    const controls = paneControls(pane);

    const orderBy = selectedValue(controls, "orderBy");

    return {
        orderBy: isSignalOrderBy(orderBy) ? orderBy : DEFAULT_ORDER_BY,
        volume: parseVolume(selectedValue(controls, "volume")),
        minimumProfit: parseMinimumProfit(
            selectedValue(controls, "minimumProfit"),
        ),
        hide: checkedValues(controls, "hide"),
        routes: routeFilter(checkedValues(controls, "route")),
        size: Number(pane.style.flexGrow) || DEFAULT_SIZE,
        muted: checkedValues(controls, "mute").length > 0,
    };
}

/** The last set of lists open in this browser, as the page's query string. */
const STORAGE_KEY = "arbitrator:signal-lists";

function savedQuery(): string | null {
    try {
        return localStorage.getItem(STORAGE_KEY);
    } catch {
        // Private mode / disabled storage: open the default lists.
        return null;
    }
}

function saveQuery(query: string) {
    try {
        localStorage.setItem(STORAGE_KEY, query);
    } catch {
        // Ignore: the address bar still holds the lists.
    }
}

const PATH = "/signals";

/** Path of the signals page showing these panes. */
export function panesPath(panes: SignalPane[]): string {
    return `${PATH}?${paneParams(panes).toString()}`;
}

/** Where a plain `/signals` should go instead; null when it can stay. */
function restoredPath(): string | null {
    const { pathname, search } = window.location;

    if (pathname !== PATH || search !== "") return null;

    const query = savedQuery();

    return query ? `${PATH}?${query}` : null;
}

/**
 * Open the saved lists on a plain `/signals`. Only the browser knows them, so
 * the server has already sent the default ones: keep those out of sight.
 */
export function restorePanes() {
    const path = restoredPath();

    if (!path) return;

    document.documentElement.style.visibility = "hidden";
    window.location.replace(path);
}

let synced = false;

/** Keep the address bar and the saved lists on the current filters. */
export function syncUrl() {
    const panes = paneElements();

    // The default lists are still loading while the saved ones are on their way.
    if (panes.length === 0 || restoredPath()) return;

    const next = panesPath(panes.map(readPane));

    const changed =
        next !== `${window.location.pathname}${window.location.search}`;

    // Lists sync on every live message. Saving only on opening and on changes
    // keeps two open tabs from overwriting each other all the time.
    if (synced && !changed) return;
    synced = true;
    saveQuery(next.slice(PATH.length + 1));

    if (changed) window.history.replaceState(window.history.state, "", next);
}
