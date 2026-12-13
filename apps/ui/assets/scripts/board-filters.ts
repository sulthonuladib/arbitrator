/**
 * Shared client half of a live card board (`signal-board.ts`,
 * `maker-board.ts`).
 *
 * The WebSocket only swaps the cards that changed, so a board script never
 * replaces the list. After every push (and every control change) it applies:
 *
 * - `hide`: cards with a hidden exchange on either leg get `display: none`.
 * - `route`: the server streams only the checked routes, but this local pass
 *   hides a card at once while the channel switch is in flight. All routes
 *   checked (or none, for a stale form) means no route filtering.
 * - rank: descending by one numeric data attribute, via CSS `order`.
 *
 * `order` instead of moving nodes matters: re-appending a card between the
 * mousedown and mouseup of a copy click retargets the click, so `clipboard.js`
 * never sees it and the page can jump.
 *
 * The state is mirrored into the URL with `replaceState` (not push: the board
 * changes every 500ms and the user did not navigate). Defaults are omitted to
 * keep the canonical view at the bare path.
 */

export type BoardConfig = {
    /** The controls form (`#signal-controls`). */
    form: string;
    hideCount: string;
    routeCount: string;
    filterEmpty: string;
    /** Data attribute the cards are ranked by, descending. */
    sortAttr(form: HTMLFormElement): string;
    /**
     * Extra single-valued URL params this board owns, besides `hide` and
     * `route`: a param equal to its `fallback` is dropped from the URL.
     */
    params(form: HTMLFormElement): Array<{
        name: string;
        value: string;
        fallback: string;
    }>;
};

export type BoardState = {
    hide: Set<string>;
    routes: Set<string>;
    routeCount: number;
};

function readState(form: HTMLFormElement): BoardState {
    const hide = new Set(
        Array.from(
            form.querySelectorAll<HTMLInputElement>(
                'input[name="hide"]:checked',
            ),
        ).map((input) => input.value),
    );
    const routeInputs = Array.from(
        form.querySelectorAll<HTMLInputElement>('input[name="route"]'),
    );
    const routes = new Set(
        routeInputs
            .filter((input) => input.checked)
            .map((input) => input.value),
    );
    return { hide, routes, routeCount: routeInputs.length };
}

function routeFilterActive(state: BoardState): boolean {
    return state.routes.size > 0 && state.routes.size < state.routeCount;
}

/**
 * Only the params this board owns are touched, and nothing is written when the
 * URL already matches, so a steady board costs no work.
 */
function syncUrl(
    config: BoardConfig,
    form: HTMLFormElement,
    state: BoardState,
) {
    const url = new URL(window.location.href);
    const params = url.searchParams;

    for (const { name, value, fallback } of config.params(form)) {
        if (value === fallback) params.delete(name);
        else params.set(name, value);
    }

    params.delete("hide");
    for (const slug of [...state.hide].sort()) params.append("hide", slug);

    params.delete("route");
    if (routeFilterActive(state)) {
        for (const route of [...state.routes].sort()) {
            params.append("route", route);
        }
    }

    const query = params.toString();
    const next = `${url.pathname}${query ? `?${query}` : ""}`;
    const current = `${window.location.pathname}${window.location.search}`;
    if (next === current) return;

    window.history.replaceState(window.history.state, "", next);
}

/**
 * Apply hide/route/rank to the board. Returns the visible cards in rank order
 * (empty when the board has no grid), or `null` when this board is not on the
 * page.
 */
export function applyBoard(config: BoardConfig): HTMLElement[] | null {
    const form = document.querySelector<HTMLFormElement>(config.form);
    if (!form) return null;

    const state = readState(form);
    syncUrl(config, form, state);
    const filterByRoute = routeFilterActive(state);

    // Keep the badges in sync even when the board is empty (no grid to walk).
    const count = document.querySelector(config.hideCount);
    if (count) {
        count.textContent = state.hide.size > 0 ? ` (${state.hide.size})` : "";
    }
    const routeLabel = document.querySelector(config.routeCount);
    if (routeLabel) {
        routeLabel.textContent = filterByRoute
            ? ` (${state.routes.size}/${state.routeCount})`
            : "";
    }

    const list = document.querySelector<HTMLElement>("[data-signal-list]");
    if (!list) return [];

    const attr = config.sortAttr(form);
    const nodes = Array.from(
        list.querySelectorAll<HTMLElement>("[data-signal-node]"),
    );

    const visible: HTMLElement[] = [];
    for (const node of nodes) {
        const hidden =
            state.hide.has(node.dataset.buySlug ?? "") ||
            state.hide.has(node.dataset.sellSlug ?? "") ||
            (filterByRoute && !state.routes.has(node.dataset.route ?? ""));
        node.style.display = hidden ? "none" : "";
    }

    nodes.sort(
        (a, b) =>
            Number(b.getAttribute(attr) ?? 0) -
            Number(a.getAttribute(attr) ?? 0),
    );
    for (const [index, node] of nodes.entries()) {
        node.style.order = String(index);
        if (node.style.display !== "none") visible.push(node);
    }

    // The server only renders the empty state when there are no cards at all;
    // local filters hiding every card needs its own message.
    document
        .querySelector(config.filterEmpty)
        ?.classList.toggle("hidden", visible.length > 0);

    return visible;
}

/** Wire a board: reapply on control change and on load. */
export function initBoard(config: BoardConfig, apply: () => void) {
    const start = () => {
        const form = document.querySelector(config.form);
        if (!form) return;
        form.addEventListener("change", apply);
        apply();
    };
    if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", start);
    } else {
        start();
    }
}
