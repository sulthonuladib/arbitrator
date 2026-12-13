/**
 * Client-side hide/sort for the live `/signals` board. The shared mechanics
 * (hide, route, rank via CSS `order`, URL sync) live in `board-filters.ts`;
 * this file supplies the `/signals` ids, the `orderBy` sort and URL param, and
 * the alarm hook.
 *
 * Once the state is on the DOM it emits `BOARD_APPLIED_EVENT` with the now
 * first card, which is what `signal-audio.ts` plays an alarm for. Only the
 * swap path emits: a fresh page, or a local sort/hide change, is not an
 * incoming board update and must not sound the alarm.
 */

import { applyBoard, initBoard, type BoardConfig } from "./board-filters";
import { BOARD_APPLIED_EVENT, type BoardAppliedDetail } from "./board-state";

type OrderBy = "profitPercentage" | "profitVolume";

const DEFAULT_ORDER_BY: OrderBy = "profitPercentage";

const ORDER_ATTRS: Record<OrderBy, string> = {
    profitPercentage: "data-profit-percentage",
    profitVolume: "data-profit-volume",
};

function readOrderBy(form: HTMLFormElement): OrderBy {
    const value = form.querySelector<HTMLSelectElement>(
        'select[name="orderBy"]',
    )?.value;
    return value === "profitVolume" ? value : DEFAULT_ORDER_BY;
}

const config: BoardConfig = {
    form: "#signal-controls",
    hideCount: "#signal-hide-count",
    routeCount: "#signal-route-count",
    filterEmpty: "#signal-filter-empty",
    sortAttr: (form) => ORDER_ATTRS[readOrderBy(form)],
    params: (form) => [
        {
            name: "orderBy",
            value: readOrderBy(form),
            fallback: DEFAULT_ORDER_BY,
        },
    ],
};

function applyState(emit = false) {
    const visible = applyBoard(config);
    if (!visible || !emit) return;

    // Already ranked, and hidden exchanges are excluded, so this is the card
    // the user sees first.
    const top = visible[0];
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

// A swap is either an incoming board push or an htmx page render; only the
// former should sound the alarm, and only a push carries new percentages.
document.addEventListener("htmx:after:swap", () => applyState(true));

initBoard(config, () => applyState());
