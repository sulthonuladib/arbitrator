import type { CardView } from "../../src/views/components/SignalCard";

/**
 * How signal cards look and move. Kept on the device, so each screen can have
 * its own.
 */
const VIEW_KEY = "arbitrator:signal-card-view";
const MOTION_KEY = "arbitrator:signal-card-motion";

/** On the page itself, as the scripts that need it do not share variables. */
const STILL_ATTR = "data-signal-still";

function load(key: string): string | null {
    try {
        return localStorage.getItem(key);
    } catch {
        // Private mode / disabled storage: fall back to the default.
        return null;
    }
}

function save(key: string, value: string) {
    try {
        localStorage.setItem(key, value);
    } catch {
        // Ignore: the choice still holds until the page is left.
    }
}

let view: CardView = load(VIEW_KEY) === "compact" ? "compact" : "comfortable";

export function cardView(): CardView {
    return view;
}

export function saveCardView(next: CardView) {
    view = next;
    save(VIEW_KEY, next);
}

function setMotion(isOn: boolean) {
    document.documentElement.toggleAttribute(STILL_ATTR, !isOn);
}

// Without a choice, follow the system's.
setMotion(
    (load(MOTION_KEY) ??
        (window.matchMedia("(prefers-reduced-motion: reduce)").matches
            ? "off"
            : "on")) === "on",
);

/** Whether to animate cards now; pointless while nobody sees the page. */
export function canAnimateCards(): boolean {
    return (
        !document.hidden && !document.documentElement.hasAttribute(STILL_ATTR)
    );
}

export function saveCardMotion(isOn: boolean) {
    setMotion(isOn);
    save(MOTION_KEY, isOn ? "on" : "off");
}

/** The server cannot know the choices, so mark them on a toolbar it just sent. */
export function markCardControls() {
    for (const input of document.querySelectorAll<HTMLInputElement>(
        'input[name="card-view"]',
    )) {
        input.checked = input.value === view;
    }

    const motion = document.querySelector<HTMLInputElement>(
        'input[name="card-motion"]',
    );

    if (motion)
        motion.checked = !document.documentElement.hasAttribute(STILL_ATTR);
}
