import { Type } from "typebox";
import { Value } from "typebox/value";

/**
 * Signal board live updates over a plain WebSocket. The server sends JSON
 * frames: `{type:"full", html}` replaces the board, `{type:"diff", added,
 * updated, removed}` patches only the changed cards.
 */
type CardMetrics = {
    buyPrice: string;
    sellPrice: string;
    profitPercentage: string;
    profitVolume: string;
    buyVolume: string;
    sellVolume: string;
    rawProfitPercentage: number;
    rawProfitVolume: number;
};

type DiffFrame = {
    type: "diff";
    added: string[];
    updated: Array<
        { id: string; html: string } | { id: string; metrics: CardMetrics }
    >;
    removed: string[];
};

type FullFrame = { type: "full"; html: string };

type Frame = FullFrame | DiffFrame;

const isFullFrame = (value: Frame): value is FullFrame => value.type === "full";

let socket: WebSocket | null = null;
let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
let reconnectDelay = 500;
let currentUrl = "";

type HtmxApi = { process?: (el: Element) => void };

function process(root: Element) {
    // SAFETY: htmx is loaded as a classic script before this bundle and exposes
    // the global object with `process`.
    const api = (globalThis as { htmx?: HtmxApi }).htmx;

    api?.process?.(root);
}

function refreshBoardState() {
    document.dispatchEvent(new CustomEvent("signal-board:refresh"));
}

function replaceBoard(html: string) {
    const board = document.getElementById("signal-board");

    if (!board) return;
    board.innerHTML = html;
    process(board);
    refreshBoardState();
}

const METRIC_KEYS = [
    "buyPrice",
    "sellPrice",
    "profitPercentage",
    "profitVolume",
    "buyVolume",
    "sellVolume",
] as const;

function patchMetrics(card: HTMLElement, metrics: CardMetrics) {
    for (const key of METRIC_KEYS) {
        const node = card.querySelector<HTMLElement>(
            `[data-signal-metric="${key}"]`,
        );

        if (node) node.textContent = metrics[key];
    }

    card.dataset.profitPercentage = String(metrics.rawProfitPercentage);
    card.dataset.profitVolume = String(metrics.rawProfitVolume);
}

function patchBoard(frame: DiffFrame) {
    const list = document.getElementById("signal-list");

    if (!list) return;

    for (const id of frame.removed) {
        document.getElementById(id)?.remove();
    }

    for (const item of frame.updated) {
        const existing = document.getElementById(item.id);

        if (!existing) continue;

        if ("metrics" in item) {
            patchMetrics(existing, item.metrics);
            continue;
        }

        const template = document.createElement("template");

        template.innerHTML = item.html;
        const next = template.content.firstElementChild;

        if (next) {
            existing.replaceWith(next);
            process(next);
        }
    }

    for (const html of frame.added) {
        const template = document.createElement("template");

        template.innerHTML = html;
        const node = template.content.firstElementChild;

        if (node) {
            list.appendChild(node);
            process(node);
        }
    }

    refreshBoardState();
}

const FullFrameSchema = Type.Object({
    type: Type.Literal("full"),
    html: Type.String(),
});

const CardMetricsSchema = Type.Object({
    buyPrice: Type.String(),
    sellPrice: Type.String(),
    profitPercentage: Type.String(),
    profitVolume: Type.String(),
    buyVolume: Type.String(),
    sellVolume: Type.String(),
    rawProfitPercentage: Type.Number(),
    rawProfitVolume: Type.Number(),
});

const UpdatedItemSchema = Type.Union([
    Type.Object({ id: Type.String(), html: Type.String() }),
    Type.Object({ id: Type.String(), metrics: CardMetricsSchema }),
]);

const DiffFrameSchema = Type.Object({
    type: Type.Literal("diff"),
    added: Type.Array(Type.String()),
    updated: Type.Array(UpdatedItemSchema),
    removed: Type.Array(Type.String()),
});

function parseFrame(raw: string): Frame | null {
    let value: unknown;

    try {
        value = JSON.parse(raw);
    } catch {
        return null;
    }

    if (Value.Check(FullFrameSchema, value)) return value;

    if (Value.Check(DiffFrameSchema, value)) return value;

    return null;
}

function handleFrame(raw: string) {
    const parsed = parseFrame(raw);

    if (!parsed) return;

    if (isFullFrame(parsed)) replaceBoard(parsed.html);
    else patchBoard(parsed);
}

function closeSocket() {
    if (reconnectTimer) clearTimeout(reconnectTimer);
    reconnectTimer = undefined;
    socket?.close();
    socket = null;
}

function connect(url: string) {
    closeSocket();
    currentUrl = url;
    const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
    const ws = new WebSocket(`${protocol}//${window.location.host}${url}`);

    socket = ws;

    ws.addEventListener("open", () => {
        reconnectDelay = 500;
    });

    ws.addEventListener("message", (event) => {
        if (ws !== socket) return;

        if (event.data instanceof Blob) {
            void event.data.text().then((text) => handleFrame(text));

            return;
        }

        handleFrame(String(event.data));
    });

    ws.addEventListener("close", () => {
        if (ws !== socket) return;
        socket = null;
        scheduleReconnect();
    });

    ws.addEventListener("error", () => ws.close());
}

function scheduleReconnect() {
    if (!currentUrl || reconnectTimer) return;
    const delay = reconnectDelay;

    reconnectDelay = Math.min(reconnectDelay * 2, 10_000);
    reconnectTimer = setTimeout(() => {
        reconnectTimer = undefined;

        if (currentUrl) connect(currentUrl);
    }, delay);
}

function sendSubscription() {
    if (!socket || socket.readyState !== WebSocket.OPEN) return;
    const form = document.querySelector<HTMLFormElement>("#signal-controls");

    const orderBy = form?.querySelector<HTMLSelectElement>(
        'select[name="orderBy"]',
    )?.value;

    const routes = Array.from(
        form?.querySelectorAll<HTMLInputElement>(
            'input[name="route"]:checked',
        ) ?? [],
    ).map((input) => input.value);

    const allRoutes = form?.querySelectorAll<HTMLInputElement>(
        'input[name="route"]',
    ).length;

    const filtered = routes.length > 0 && routes.length < (allRoutes ?? 0);

    socket.send(
        JSON.stringify({
            orderBy:
                orderBy === "profitVolume"
                    ? "profitVolume"
                    : "profitPercentage",
            route: filtered ? routes : [],
        }),
    );
}

function init() {
    const live = document.getElementById("signal-live");

    if (!live) {
        closeSocket();

        return;
    }

    const url = live.dataset.signalStream;

    if (!url) return;

    if (url === currentUrl && socket?.readyState === WebSocket.OPEN) return;
    connect(url);

    const form = document.querySelector<HTMLFormElement>("#signal-controls");

    form?.addEventListener("change", (event) => {
        const target = event.target;

        if (!(
            target instanceof HTMLInputElement ||
            target instanceof HTMLSelectElement
        ))
            return;

        if (target.name !== "orderBy" && target.name !== "route") return;
        sendSubscription();
    });
}

if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
} else {
    init();
}

// Re-init after htmx page navigation swaps the signals page in.
document.addEventListener("htmx:after:swap", () => {
    if (document.getElementById("signal-live")) init();
    else closeSocket();
});
