import {
    minimumProfitLabel,
    SIGNAL_ROUTES,
    type SignalOrderBy,
    volumeLabel,
} from "../../src/views/pages/signal-panes";
import {
    BOARD_APPLIED_EVENT,
    BOARD_REFRESH_EVENT,
    type BoardAppliedDetail,
    type BoardRefreshDetail,
    type BoardTop,
    paneControls,
    paneElements,
    readPane,
    restorePanes,
    syncUrl,
} from "./board-state";
import { glideCards } from "./card-glide";

// This runs in the head, so nothing of the default lists is drawn yet.
restorePanes();

const ORDER_ATTRS: Record<SignalOrderBy, string> = {
    profitPercentage: "data-profit-percentage",
    profitVolume: "data-profit-volume",
};

function setText(root: HTMLElement | null, selector: string, text: string) {
    const node = root?.querySelector(selector);

    if (node && node.textContent !== text) node.textContent = text;
}

/** Hide and sort one list's cards; returns the first one left, if any. */
function applyPane(pane: HTMLElement): BoardTop | null {
    const controls = paneControls(pane);
    const { orderBy, hide, routes, volume, minimumProfit } = readPane(pane);
    const hidden = new Set(hide);
    const shown = new Set<string>(routes);

    // Keep the badges in sync even when the board is empty (no grid to walk).
    setText(
        controls,
        "[data-signal-hide-count]",
        hidden.size > 0 ? ` (${hidden.size})` : "",
    );
    setText(
        controls,
        "[data-signal-route-count]",
        shown.size > 0 ? ` (${shown.size}/${SIGNAL_ROUTES.length})` : "",
    );

    setText(controls, "[data-signal-volume-label]", volumeLabel(volume));
    setText(
        controls,
        "[data-signal-minimum-label]",
        minimumProfitLabel(minimumProfit),
    );

    const nodes = Array.from(
        pane.querySelectorAll<HTMLElement>("[data-signal-node]"),
    );

    let visible = 0;

    for (const node of nodes) {
        const filtered =
            hidden.has(node.dataset.buySlug ?? "") ||
            hidden.has(node.dataset.sellSlug ?? "") ||
            (shown.size > 0 && !shown.has(node.dataset.route ?? ""));

        node.style.display = filtered ? "none" : "";

        if (!filtered) visible += 1;
    }

    // A split list's menu button shows the letters of its routes.
    for (const chip of controls?.querySelectorAll<HTMLElement>(
        "[data-signal-route-chip]",
    ) ?? []) {
        chip.hidden =
            shown.size > 0 && !shown.has(chip.dataset.signalRouteChip ?? "");
    }

    const attr = ORDER_ATTRS[orderBy];

    nodes.sort((a, b) => {
        const av = Number(a.getAttribute(attr) ?? 0);
        const bv = Number(b.getAttribute(attr) ?? 0);

        return bv - av;
    });

    for (const [index, node] of nodes.entries()) {
        const order = String(index);

        if (node.style.order !== order) node.style.order = order;
    }

    const list = pane.querySelector<HTMLElement>("[data-signal-list]");

    if (list) glideCards(list);

    // The server only renders the empty state when there are no signals at
    // all; local filters hiding every card needs its own message.
    pane.querySelector("[data-signal-filter-empty]")?.classList.toggle(
        "hidden",
        visible > 0,
    );

    // `nodes` is already sorted, so the first one still displayed on the board
    // is the card the user sees first. Hidden exchanges must not win the rank.
    const top = nodes.find((node) => node.style.display !== "none");

    return top
        ? { profitPercentage: Number(top.dataset.profitPercentage ?? 0) }
        : null;
}

function applyState(emit: boolean) {
    const panes = paneElements();

    if (panes.length === 0) return;

    syncUrl();

    // One alarm for the whole page: lists beeping on their own would cut each
    // other off, so the best card among the audible ones decides.
    let best: BoardTop | null = null;

    for (const pane of panes) {
        const top = applyPane(pane);

        if (!top || readPane(pane).muted) continue;

        if (!best || top.profitPercentage > best.profitPercentage) best = top;
    }

    if (!emit) return;

    document.dispatchEvent(
        new CustomEvent<BoardAppliedDetail>(BOARD_APPLIED_EVENT, {
            detail: { top: best },
        }),
    );
}

// One message can redraw a few lists: apply once after all of them, still before
// the browser paints. Not `requestAnimationFrame`, which stops while the page is
// in the background, and the alarm has to sound there too.
let queued = false;
let queuedEmit = false;

function scheduleApply(emit: boolean) {
    queuedEmit = queuedEmit || emit;

    if (queued) return;
    queued = true;
    queueMicrotask(() => {
        queued = false;
        const shouldEmit = queuedEmit;
        queuedEmit = false;

        applyState(shouldEmit);
    });
}

document.addEventListener("htmx:after:swap", () => scheduleApply(false));

document.addEventListener(BOARD_REFRESH_EVENT, (event) => {
    const pane = event.target;

    const detail: BoardRefreshDetail | undefined =
        event instanceof CustomEvent ? event.detail : undefined;

    // Every message sounds the alarm again while there is an opportunity, but
    // one for a muted list must not re-sound another list's.
    scheduleApply(
        detail?.live === true &&
            pane instanceof HTMLElement &&
            !readPane(pane).muted,
    );
});

// Delegated so the controls keep working across htmx page swaps.
document.addEventListener("change", (event) => {
    if (
        event.target instanceof Element &&
        event.target.closest("[data-signal-controls]")
    ) {
        scheduleApply(false);
    }
});

if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", () => applyState(false));
} else {
    applyState(false);
}
