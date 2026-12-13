/**
 * Client-side hide/sort for the `/maker-signals` board (see
 * `board-filters.ts`), plus the live age of each side.
 *
 * Cards always rank by `data-gap-percentage`. `maxAge` is a channel input sent
 * to the socket by htmx; here it is only mirrored into the URL.
 *
 * Each `<time data-age-at="<epoch ms>">` is rewritten every second (and after
 * every swap, since a morph resets it to the server's time-of-day text) as a
 * compact relative age: `4s`, `2m 05s`, `1h 03m`.
 */

import { applyBoard, initBoard, type BoardConfig } from "./board-filters";

const DEFAULT_MAX_AGE = "5m";

function readMaxAge(form: HTMLFormElement): string {
    return (
        form.querySelector<HTMLSelectElement>('select[name="maxAge"]')?.value ??
        DEFAULT_MAX_AGE
    );
}

const config: BoardConfig = {
    form: "#maker-controls",
    hideCount: "#maker-hide-count",
    routeCount: "#maker-route-count",
    filterEmpty: "#maker-filter-empty",
    sortAttr: () => "data-gap-percentage",
    params: (form) => [
        { name: "maxAge", value: readMaxAge(form), fallback: DEFAULT_MAX_AGE },
    ],
};

function formatAge(ms: number): string {
    const seconds = Math.max(0, Math.floor(ms / 1000));
    if (seconds < 60) return `${seconds}s`;
    const minutes = Math.floor(seconds / 60);
    if (minutes < 60) {
        return `${minutes}m ${String(seconds % 60).padStart(2, "0")}s`;
    }
    return `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, "0")}m`;
}

function renderAges() {
    const board = document.querySelector("#maker-board");
    if (!board) return;
    const now = Date.now();
    for (const node of board.querySelectorAll<HTMLElement>("[data-age-at]")) {
        const at = Number(node.dataset.ageAt);
        if (!Number.isFinite(at)) continue;
        const text = formatAge(now - at);
        if (node.textContent !== text) node.textContent = text;
    }
}

function applyState() {
    if (applyBoard(config) === null) return;
    renderAges();
}

document.addEventListener("htmx:after:swap", applyState);
setInterval(renderAges, 1000);

initBoard(config, applyState);
