import { SignalBoard } from "../../src/views/components/SignalBoard";
import {
    type CardView,
    metricTexts,
    SignalCard,
} from "../../src/views/components/SignalCard";
import {
    type CardSignal,
    type Frame,
    FrameSchema,
    isSameCard,
    type Signal,
    signalId,
    SnapshotSchema,
    type Subscribe,
} from "../../src/views/pages/signal-frames";
import { channelOf } from "../../src/views/pages/signal-panes";
import {
    BOARD_REFRESH_EVENT,
    type BoardRefreshDetail,
    paneElements,
    readPane,
} from "./board-state";
import {
    canAnimateCards,
    cardView,
    markCardControls,
    saveCardMotion,
    saveCardView,
} from "./card-view";
import {
    learn,
    parseJson,
    readCatalog,
    reloadExchanges,
    toCard,
} from "./signal-catalog";

/**
 * Draws the signal lists and keeps them live over one WebSocket for the whole
 * page. The server only sends data (see `signal-frames.ts`): `full` holds a
 * channel's signals, `diff` what changed in them since. The exchanges and coins
 * they name are kept in `signal-catalog.ts`.
 */

type Signals = Map<string, Signal>;

/** The latest signals of every channel (`channelOf`) a list is on. */
const channels = new Map<string, Signals>();

/** What each list's cards were last drawn from. */
const drawn = new WeakMap<HTMLElement, { view: CardView; signals: Signals }>();

type HtmxApi = { process?: (el: Element) => void };

/** Cards carry `hx-*` attributes, which htmx only finds in its own swaps. */
function process(root: Element) {
    // SAFETY: htmx is loaded as a classic script before this bundle and exposes
    // the global object with `process`.
    const api = (globalThis as { htmx?: HtmxApi }).htmx;

    api?.process?.(root);
}

/** Signals with an exchange that was added after the page opened wait for it. */
function toCards(signals: Iterable<Signal>): CardSignal[] {
    const cards: CardSignal[] = [];
    let isMissing = false;

    for (const signal of signals) {
        const card = toCard(signal);

        if (card) cards.push(card);
        else isMissing = true;
    }

    if (isMissing) void drawMissing();

    return cards;
}

async function drawMissing() {
    if (await reloadExchanges()) drawAll();
}

function createCard(signal: CardSignal, view: CardView): Element | null {
    const template = document.createElement("template");
    template.innerHTML = String(SignalCard({ signal, view }));

    return template.content.firstElementChild;
}

/** Write only the numbers that read differently now. */
function updateCard(
    card: HTMLElement,
    before: Signal,
    after: Signal,
    view: CardView,
) {
    const old = metricTexts(before, view);
    const next = metricTexts(after, view);

    for (const node of card.querySelectorAll<HTMLElement>(
        "[data-signal-metric]",
    )) {
        // SAFETY: `SignalCard` only puts metric names in this attribute.
        const name = node.dataset.signalMetric as keyof typeof next;
        const { html, title } = next[name];

        if (html !== old[name].html) node.innerHTML = html;

        if (title && title !== old[name].title) node.title = title;
    }

    card.dataset.profitPercentage = String(after.profitPercentage);
    card.dataset.profitVolume = String(after.profitVolume);
}

/** Bring drawn cards from one set of signals to the next. */
function updateList(
    list: Element,
    before: Signals,
    after: Signals,
    view: CardView,
) {
    const cards = new Map(
        Array.from(
            list.querySelectorAll<HTMLElement>("[data-signal-id]"),
            (card) => [card.dataset.signalId, card],
        ),
    );

    for (const [id, card] of cards) {
        if (!id || !after.has(id)) card.remove();
    }

    const redrawn: Signal[] = [];

    for (const [id, signal] of after) {
        const old = before.get(id);
        const card = cards.get(id);

        if (card && old === signal) continue;

        if (card && old && isSameCard(old, signal))
            updateCard(card, old, signal, view);
        else redrawn.push(signal);
    }

    for (const signal of toCards(redrawn)) {
        const card = cards.get(signalId(signal));
        const next = createCard(signal, view);

        if (!next) continue;

        if (card) card.replaceWith(next);
        else list.append(next);
        process(next);
    }
}

/** Show a list's current signals; `live` when they just came in. */
function draw(pane: HTMLElement, live: boolean) {
    const query = readPane(pane);
    const signals = channels.get(channelOf(query));
    const board = pane.querySelector("[data-signal-board]");

    // A list that just changed filters keeps its cards until the new ones come.
    if (!signals || !board) return;

    const view = cardView();
    const before = drawn.get(pane);
    const list = board.querySelector("[data-signal-list]");

    if (list && before?.view === view && signals.size > 0) {
        updateList(list, before.signals, signals, view);
    } else {
        board.innerHTML = String(
            SignalBoard({
                signals: toCards(signals.values()),
                usesEngine: query.volume !== "old",
                view,
            }),
        );
        process(board);
    }

    drawn.set(pane, { view, signals });
    pane.dispatchEvent(
        new CustomEvent<BoardRefreshDetail>(BOARD_REFRESH_EVENT, {
            bubbles: true,
            detail: { live },
        }),
    );
}

function drawAll() {
    for (const pane of paneElements()) draw(pane, false);
}

/**
 * Redraw in the other card size with a crossfade. The sizes fit a different
 * number of columns, so moving each card to its new place would send them all
 * across each other.
 */
function fadeToSize() {
    // Older browsers have no view transitions: they switch at once.
    if (!canAnimateCards() || !("startViewTransition" in document)) {
        drawAll();

        return;
    }

    // Rejects when a second click cuts the fade short; the cards are right.
    document.startViewTransition(drawAll).ready.catch(() => {});
}

const byId = (signals: Signal[]): Signals =>
    new Map(signals.map((signal) => [signalId(signal), signal]));

/** A channel's signals after this frame; null for one the page has left. */
function applyFrame(frame: Frame): Signals | null {
    if (frame.type === "full") return byId(frame.signals);

    const known = channels.get(frame.channel);

    if (!known) return null;

    const next = new Map(known);

    for (const id of frame.removed) next.delete(id);

    for (const { id, ...metrics } of frame.updated) {
        const signal = next.get(id);

        if (signal) next.set(id, { ...signal, ...metrics });
    }

    for (const signal of frame.added) next.set(signalId(signal), signal);

    return next;
}

function handleFrame(raw: string) {
    const frame = parseJson(FrameSchema, raw);

    if (!frame) return;

    // Each coin only comes once, even in a frame for a list that just left.
    learn(frame);
    const signals = applyFrame(frame);

    if (!signals) return;

    channels.set(frame.channel, signals);

    for (const pane of paneElements()) {
        if (channelOf(readPane(pane)) === frame.channel) draw(pane, true);
    }
}

/** Changing one of these needs other signals; the rest only hides cards. */
const SERVER_FILTERS = new Set(["orderBy", "route", "volume", "minimumProfit"]);

const MIN_RECONNECT_DELAY = 500;
const MAX_RECONNECT_DELAY = 10_000;

let socket: WebSocket | null = null;
let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
let reconnectDelay = MIN_RECONNECT_DELAY;

/** Tell the server which lists the page has now; it answers for new ones. */
function subscribe() {
    const panes = paneElements().map(readPane);
    const wanted = new Set(panes.map(channelOf));

    for (const channel of channels.keys()) {
        if (!wanted.has(channel)) channels.delete(channel);
    }

    if (socket?.readyState !== WebSocket.OPEN) return;

    const message: Subscribe = {
        lists: panes.map(({ orderBy, routes, volume, minimumProfit }) => ({
            orderBy,
            routes,
            volume,
            minimumProfit,
        })),
    };

    socket.send(JSON.stringify(message));
}

function connect() {
    reconnectTimer = undefined;
    const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
    const ws = new WebSocket(`${protocol}//${window.location.host}/signals/ws`);

    socket = ws;

    ws.addEventListener("open", () => {
        reconnectDelay = MIN_RECONNECT_DELAY;
        subscribe();
    });

    ws.addEventListener("message", (event) => {
        if (ws === socket) handleFrame(String(event.data));
    });

    ws.addEventListener("close", () => {
        if (ws !== socket) return;
        socket = null;
        reconnectTimer = setTimeout(connect, reconnectDelay);
        reconnectDelay = Math.min(reconnectDelay * 2, MAX_RECONNECT_DELAY);
    });

    ws.addEventListener("error", () => ws.close());
}

function disconnect() {
    clearTimeout(reconnectTimer);
    reconnectTimer = undefined;
    const ws = socket;

    socket = null;
    ws?.close();
    channels.clear();
}

/** Start a new list from the signals the server put in the page. */
function drawFirst(pane: HTMLElement) {
    const channel = channelOf(readPane(pane));

    // Another list's live signals are newer than the ones in the page.
    if (!channels.has(channel) || socket?.readyState !== WebSocket.OPEN) {
        const signals = parseJson(
            SnapshotSchema,
            pane.querySelector("[data-signal-snapshot]")?.textContent ?? "",
        );

        if (signals) channels.set(channel, byId(signals));
    }

    draw(pane, false);
}

/** Splitting, closing and page navigation swap lists in and out. */
function syncPage() {
    markCardControls();
    const panes = paneElements();

    if (panes.length === 0) {
        disconnect();

        return;
    }

    readCatalog();

    for (const pane of panes) {
        if (!drawn.has(pane)) drawFirst(pane);
    }

    if (socket || reconnectTimer) subscribe();
    else connect();
}

document.addEventListener("change", (event) => {
    const target = event.target;

    if (!(
        target instanceof HTMLInputElement ||
        target instanceof HTMLSelectElement
    ))
        return;

    if (target.name === "card-view") {
        saveCardView(target.value === "compact" ? "compact" : "comfortable");
        fadeToSize();
    } else if (SERVER_FILTERS.has(target.name)) {
        subscribe();
        drawAll();
    } else if (
        target.name === "card-motion" &&
        target instanceof HTMLInputElement
    ) {
        saveCardMotion(target.checked);
    }
});

document.addEventListener("htmx:after:swap", syncPage);

if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", syncPage);
} else {
    syncPage();
}
