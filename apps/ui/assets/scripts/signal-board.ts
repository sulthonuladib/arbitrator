import { BOARD_APPLIED_EVENT, type BoardAppliedDetail } from "./board-state";

type OrderBy = "profitPercentage" | "profitVolume";

const DEFAULT_ORDER_BY: OrderBy = "profitPercentage";

const ORDER_ATTRS: Record<OrderBy, string> = {
    profitPercentage: "data-profit-percentage",
    profitVolume: "data-profit-volume",
};

type ControlsState = {
    orderBy: OrderBy;
    hide: Set<string>;
    routes: Set<string>;
    routeCount: number;
};

const isOrderBy = (value: string | undefined): value is OrderBy =>
    value === "profitPercentage" || value === "profitVolume";

function readState(): ControlsState {
    const form = document.querySelector<HTMLFormElement>("#signal-controls");

    const selected = form?.querySelector<HTMLSelectElement>(
        'select[name="orderBy"]',
    )?.value;

    const orderBy = isOrderBy(selected) ? selected : "profitPercentage";

    const hide = new Set(
        Array.from(
            form?.querySelectorAll<HTMLInputElement>(
                'input[name="hide"]:checked',
            ) ?? [],
        ).map((input) => input.value),
    );

    const routeInputs = Array.from(
        form?.querySelectorAll<HTMLInputElement>('input[name="route"]') ?? [],
    );

    const routes = new Set(
        routeInputs
            .filter((input) => input.checked)
            .map((input) => input.value),
    );

    return { orderBy, hide, routes, routeCount: routeInputs.length };
}

type BoardState = ReturnType<typeof readState>;

function syncUrl(state: BoardState) {
    const url = new URL(window.location.href);
    const params = url.searchParams;

    if (state.orderBy === DEFAULT_ORDER_BY) params.delete("orderBy");
    else params.set("orderBy", state.orderBy);

    params.delete("hide");

    for (const slug of [...state.hide].sort()) params.append("hide", slug);

    params.delete("route");

    const routeFilterActive =
        state.routes.size > 0 && state.routes.size < state.routeCount;

    if (routeFilterActive) {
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

function applyState(emit = false) {
    if (!document.querySelector("#signal-controls")) return;

    const state = readState();
    syncUrl(state);
    const { orderBy, hide, routes, routeCount } = state;
    const filterByRoute = routes.size > 0 && routes.size < routeCount;

    // Keep the badges in sync even when the board is empty (no grid to walk).
    const count = document.querySelector("#signal-hide-count");

    if (count) count.textContent = hide.size > 0 ? ` (${hide.size})` : "";

    const routeLabel = document.querySelector("#signal-route-count");

    if (routeLabel) {
        routeLabel.textContent = filterByRoute
            ? ` (${routes.size}/${routeCount})`
            : "";
    }

    const list = document.querySelector<HTMLElement>("[data-signal-list]");

    if (!list) return;

    const attr = ORDER_ATTRS[orderBy];

    const nodes = Array.from(
        list.querySelectorAll<HTMLElement>("[data-signal-node]"),
    );

    let visible = 0;

    for (const node of nodes) {
        const hidden =
            hide.has(node.dataset.buySlug ?? "") ||
            hide.has(node.dataset.sellSlug ?? "") ||
            (filterByRoute && !routes.has(node.dataset.route ?? ""));

        node.style.display = hidden ? "none" : "";

        if (!hidden) visible += 1;
    }

    nodes.sort((a, b) => {
        const av = Number(a.getAttribute(attr) ?? 0);
        const bv = Number(b.getAttribute(attr) ?? 0);

        return bv - av;
    });

    for (const [index, node] of nodes.entries()) {
        const order = String(index);

        if (node.style.order !== order) node.style.order = order;
    }

    // The server only renders the empty state when there are no signals at
    // all; local filters hiding every card needs its own message.
    const filterEmpty = document.querySelector("#signal-filter-empty");

    if (filterEmpty) {
        filterEmpty.classList.toggle("hidden", visible > 0);
    }

    if (!emit) return;

    // `nodes` is already sorted, so the first one still displayed on the board
    // is the card the user sees first. Hidden exchanges must not win the rank.
    const top = nodes.find((node) => node.style.display !== "none");
    document.dispatchEvent(
        new CustomEvent<BoardAppliedDetail>(BOARD_APPLIED_EVENT, {
            detail: {
                top: top
                    ? {
                          id: top.id,
                          profitPercentage: Number(
                              top.dataset.profitPercentage ?? 0,
                          ),
                      }
                    : null,
            },
        }),
    );
}

function init() {
    const form = document.querySelector("#signal-controls");

    if (!form) return;

    form.addEventListener("change", () => scheduleApply(false));
    applyState();
}

// A swap is either an incoming board push or an htmx page render; only the
// former should sound the alarm, and only a push carries new percentages.
// One websocket push can carry dozens of card partials: batch them into a
// single apply per animation frame instead of sorting the board per card.
let queued = false;
let queuedEmit = false;

function scheduleApply(emit: boolean) {
    queuedEmit = queuedEmit || emit;

    if (queued) return;
    queued = true;
    requestAnimationFrame(() => {
        queued = false;
        const shouldEmit = queuedEmit;
        queuedEmit = false;

        applyState(shouldEmit);
    });
}

document.addEventListener("htmx:after:swap", () => scheduleApply(true));

document.addEventListener("signal-board:refresh", () => scheduleApply(true));

if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
} else {
    init();
}
