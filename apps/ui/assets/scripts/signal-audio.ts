import { BOARD_APPLIED_EVENT, type BoardAppliedDetail } from "./board-state";

const VOLUME_KEY = "arbitrator:signal-volume";
const MUTED_KEY = "arbitrator:signal-muted";
const DEFAULT_VOLUME = 50;
const MIN_PERCENTAGE = 1;
const MAX_TRACK = 5;
const PERCENT = 100;

function readStorage(key: string): string | null {
    try {
        return localStorage.getItem(key);
    } catch {
        // Private mode / disabled storage: fall back to the defaults.
        return null;
    }
}

function writeStorage(key: string, value: string) {
    try {
        localStorage.setItem(key, value);
    } catch {
        // Ignore: the control still works for this page load.
    }
}

function clampVolume(value: number): number {
    if (!Number.isFinite(value)) return DEFAULT_VOLUME;

    return Math.min(100, Math.max(0, Math.round(value)));
}

let volume = clampVolume(Number(readStorage(VOLUME_KEY) ?? DEFAULT_VOLUME));
let muted = readStorage(MUTED_KEY) === "true";
let playing: HTMLAudioElement | null = null;

function alarms(): HTMLAudioElement[] {
    return Array.from(
        document.querySelectorAll<HTMLAudioElement>("audio[data-signal-alarm]"),
    );
}

/** `preload="auto"` is only a hint; a real `load()` makes the first alarm instant. */
const primed = new WeakSet<HTMLAudioElement>();

function primeAlarms() {
    for (const alarm of alarms()) {
        if (primed.has(alarm)) continue;
        primed.add(alarm);
        alarm.load();
    }
}

function applyVolume() {
    for (const alarm of alarms()) {
        alarm.volume = volume / 100;
        alarm.muted = muted || volume === 0;
    }
}

function renderControls() {
    const silent = muted || volume === 0;

    // The split lists' own alarm icons show off while the whole page is silent.
    document.documentElement.toggleAttribute("data-signal-silent", silent);

    const slider = document.querySelector<HTMLInputElement>(
        "#signal-audio-volume",
    );

    const value = document.querySelector<HTMLOutputElement>(
        "#signal-audio-volume-value",
    );

    const toggle =
        document.querySelector<HTMLButtonElement>("#signal-audio-mute");

    if (slider) slider.value = String(volume);

    if (value) value.textContent = `${volume}%`;

    if (toggle) {
        toggle.setAttribute("aria-pressed", String(silent));
        toggle.setAttribute(
            "aria-label",
            silent ? "Unmute signal alarm" : "Mute signal alarm",
        );
        toggle.title = silent ? "Unmute signal alarm" : "Mute signal alarm";
        toggle
            .querySelector(".signal-audio-sound")
            ?.classList.toggle("hidden", silent);
        toggle
            .querySelector(".signal-audio-muted")
            ?.classList.toggle("hidden", !silent);
    }
}

function play(track: number) {
    if (muted || volume === 0) return;

    const alarm = document.querySelector<HTMLAudioElement>(
        `audio[data-signal-alarm="${track}"]`,
    );

    if (!alarm) return;

    // The board updates every tick; restarting the clip that is already
    // sounding would stutter, so let it finish and re-arm itself next update.
    if (alarm === playing && !alarm.paused) return;

    // Only one alarm at a time, and always from the start of the clip.
    if (playing && playing !== alarm) {
        playing.pause();
        playing.currentTime = 0;
    }

    alarm.currentTime = 0;
    void alarm.play().catch(() => {
        // Autoplay blocked: the first click/keypress on the page unlocks it.
    });
    playing = alarm;
}

function onBoardApplied(event: Event) {
    const detail: BoardAppliedDetail | undefined =
        event instanceof CustomEvent ? event.detail : undefined;

    const top = detail?.top;

    const percentage = (top?.profitPercentage ?? 0) * PERCENT;

    if (!top || percentage < MIN_PERCENTAGE) return;

    play(Math.min(MAX_TRACK, Math.floor(percentage)));
}

/** Detach the current alarm when the board (and its audio) leaves the DOM. */
function stopWhenBoardGone() {
    if (document.querySelector("audio[data-signal-alarm]")) return;

    if (playing) {
        playing.pause();
        playing.currentTime = 0;
        playing = null;
    }
}

document.addEventListener(BOARD_APPLIED_EVENT, onBoardApplied);

// Delegated so the controls keep working across htmx page swaps.
document.addEventListener("input", (event) => {
    const target = event.target;

    if (!(target instanceof HTMLInputElement)) return;

    if (target.id !== "signal-audio-volume") return;

    volume = clampVolume(Number(target.value));

    if (volume > 0) muted = false;
    writeStorage(VOLUME_KEY, String(volume));
    writeStorage(MUTED_KEY, String(muted));
    applyVolume();
    renderControls();
});

document.addEventListener("click", (event) => {
    const target = event.target;

    if (!(target instanceof Element)) return;

    if (!target.closest("#signal-audio-mute")) return;

    if (muted || volume === 0) {
        muted = false;

        if (volume === 0) volume = DEFAULT_VOLUME;
    } else {
        muted = true;
    }

    writeStorage(VOLUME_KEY, String(volume));
    writeStorage(MUTED_KEY, String(muted));
    applyVolume();
    renderControls();
});

let refreshQueued = false;

document.addEventListener("htmx:after:swap", () => {
    if (refreshQueued) return;
    refreshQueued = true;
    requestAnimationFrame(() => {
        refreshQueued = false;
        stopWhenBoardGone();
        primeAlarms();
        applyVolume();
        renderControls();
    });
});

function init() {
    primeAlarms();
    applyVolume();
    renderControls();
}

if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
} else {
    init();
}
