const STORAGE_KEY = "arbitrator:drawer";

/** Same width as `lg:drawer-open`: a rail beside the page, an overlay below. */
const desktop = window.matchMedia("(min-width: 57.6rem)");

/** The saved choice is the rail's; the overlay always starts closed. */
function restore(toggle: HTMLInputElement) {
    toggle.checked =
        desktop.matches && localStorage.getItem(STORAGE_KEY) === "open";
}

function wire(toggle: HTMLInputElement) {
    const button = document.querySelector<HTMLButtonElement>("#sidebar-toggle");

    const syncExpanded = () => {
        button?.setAttribute("aria-expanded", String(toggle.checked));
    };

    const reset = () => {
        restore(toggle);
        syncExpanded();
    };

    toggle.tabIndex = -1;
    syncExpanded();

    toggle.addEventListener("change", () => {
        if (desktop.matches) {
            localStorage.setItem(
                STORAGE_KEY,
                toggle.checked ? "open" : "closed",
            );
        }

        syncExpanded();
    });

    button?.addEventListener("click", () => {
        // `.click()` toggles `checked` and fires `change`, which keeps the
        // persisted state and `aria-expanded` in step with the drawer.
        toggle.click();
    });

    // An expanded rail must not turn into an open overlay, or the reverse.
    desktop.addEventListener("change", reset);

    // A page from the back/forward cache keeps the state it was left in.
    window.addEventListener("pageshow", (event) => {
        if (event.persisted) reset();
    });
}

// `BaseLayout` loads this right after the checkbox and before the sidebar, so
// the sidebar's first paint already has its final width. Restoring any later
// makes daisyUI animate the change on every page load.
const toggle = document.querySelector<HTMLInputElement>("#left-drawer");

if (toggle) {
    restore(toggle);
    document.addEventListener("DOMContentLoaded", () => wire(toggle));
}
