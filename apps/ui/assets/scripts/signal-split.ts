import {
    addPane,
    closePane,
    resizePair,
    type SignalPane,
} from "../../src/views/pages/signal-panes";
import {
    paneControls,
    paneElements,
    panesPath,
    readPane,
    syncUrl,
} from "./board-state";

/** Share of the pair's width that one arrow key press moves. */
const KEY_STEP = 0.05;

type HtmxApi = {
    ajax(
        verb: "GET",
        path: string,
        options: { target: string; swap: string },
    ): Promise<void>;
};

/** Matches the list whose filters hold this element. */
const isControlledBy = (element: Element) => (pane: HTMLElement) =>
    paneControls(pane)?.contains(element) ?? false;

/** The server renders the new set of lists, toolbar included. */
async function show(panes: SignalPane[]) {
    // SAFETY: htmx is loaded as a classic script before this bundle and exposes
    // the global object with `ajax`.
    const api = (globalThis as { htmx?: HtmxApi }).htmx;

    await api?.ajax("GET", panesPath(panes), {
        target: "#main-content",
        swap: "innerHTML",
    });

    // The pressed button was replaced, which would drop keyboard focus.
    document.getElementById("signal-split")?.focus();
}

document.addEventListener("click", (event) => {
    if (!(event.target instanceof Element)) return;

    const elements = paneElements();

    if (event.target.closest("#signal-split")) {
        void show(addPane(elements.map(readPane)));

        return;
    }

    const close = event.target.closest("[data-signal-close]");
    const index = close ? elements.findIndex(isControlledBy(close)) : -1;

    if (index >= 0) void show(closePane(elements.map(readPane), index));
});

// The server marks a whole page (`fillScreen`), but swaps only replace what is
// inside: going between one list and more changes the mark around it.
document.addEventListener("htmx:after:swap", () => {
    document
        .querySelector(".drawer-content")
        ?.toggleAttribute(
            "data-fill-screen",
            document.querySelector("[data-signal-split]") !== null,
        );
});

// The menus sit in the navbar: outline the list that the open one is for.
// `toggle` does not bubble, so catch it on the way down.
document.addEventListener(
    "toggle",
    (event) => {
        const menu = event.target;

        if (!(
            menu instanceof HTMLDetailsElement &&
            menu.matches("[data-signal-menu]")
        ))
            return;

        paneElements()
            .find(isControlledBy(menu))
            ?.toggleAttribute("data-signal-active", menu.open);
    },
    true,
);

/** The panes on either side of a divider. */
function neighbours(divider: Element): [HTMLElement, HTMLElement] | null {
    const before = divider.previousElementSibling;
    const after = divider.nextElementSibling;

    return before instanceof HTMLElement && after instanceof HTMLElement
        ? [before, after]
        : null;
}

function resize(
    divider: Element,
    [before, after]: [HTMLElement, HTMLElement],
    share: number,
) {
    const width =
        after.getBoundingClientRect().right -
        before.getBoundingClientRect().left;

    // Stop where the lists do: CSS keeps them wide enough for two cards.
    const minShare = parseFloat(getComputedStyle(before).minWidth) / width;

    const [left, right] = resizePair(
        [readPane(before).size, readPane(after).size],
        share,
        Math.max(0.2, minShare || 0),
    );

    before.style.flexGrow = String(left);
    after.style.flexGrow = String(right);
    divider.setAttribute(
        "aria-valuenow",
        String(Math.round((left / (left + right)) * 100)),
    );
}

const dividerOf = (event: Event) =>
    event.target instanceof Element
        ? event.target.closest<HTMLElement>("[data-signal-divider]")
        : null;

document.addEventListener("pointerdown", (event) => {
    const divider = dividerOf(event);
    const pair = divider && neighbours(divider);

    if (!divider || !pair || event.button !== 0) return;

    const start = pair[0].getBoundingClientRect().left;
    const width = pair[1].getBoundingClientRect().right - start;

    const onMove = (move: PointerEvent) => {
        resize(divider, pair, (move.clientX - start) / width);
    };

    divider.setPointerCapture(event.pointerId);
    divider.addEventListener("pointermove", onMove);
    // Fires on release and on cancel alike.
    divider.addEventListener(
        "lostpointercapture",
        () => {
            divider.removeEventListener("pointermove", onMove);
            syncUrl();
        },
        { once: true },
    );
});

document.addEventListener("keydown", (event) => {
    const step =
        event.key === "ArrowLeft"
            ? -KEY_STEP
            : event.key === "ArrowRight"
              ? KEY_STEP
              : 0;

    const divider = step === 0 ? null : dividerOf(event);
    const pair = divider && neighbours(divider);

    if (!divider || !pair) return;

    event.preventDefault();
    const [before, after] = pair.map((pane) => readPane(pane).size);

    if (before === undefined || after === undefined) return;

    resize(divider, pair, before / (before + after) + step);
    syncUrl();
});
