const STORAGE_KEY = "arbitrator:drawer";
const DESKTOP_QUERY = "(min-width: 64rem)";

function initDrawerState() {
    const toggle = document.querySelector<HTMLInputElement>("#left-drawer");

    if (!toggle) return;

    const button = document.querySelector<HTMLButtonElement>("#sidebar-toggle");

    toggle.tabIndex = -1;

    const syncExpanded = () => {
        button?.setAttribute("aria-expanded", String(toggle.checked));
    };

    if (
        window.matchMedia(DESKTOP_QUERY).matches &&
        localStorage.getItem(STORAGE_KEY) === "open"
    ) {
        toggle.checked = true;
    }

    syncExpanded();

    toggle.addEventListener("change", () => {
        localStorage.setItem(STORAGE_KEY, toggle.checked ? "open" : "closed");
        syncExpanded();
    });

    button?.addEventListener("click", () => {
        // `.click()` toggles `checked` and fires `change`, which keeps the
        // persisted state and `aria-expanded` in step with the drawer.
        toggle.click();
    });

    closeOverlayOnNavigate(toggle);
}

function closeOverlayOnNavigate(toggle: HTMLInputElement) {
    document.addEventListener("click", (event) => {
        if (window.matchMedia(DESKTOP_QUERY).matches) return;

        const target = event.target instanceof Element ? event.target : null;

        if (!target?.closest(".drawer-side a[hx-get]")) return;

        toggle.checked = false;
    });
}

if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", initDrawerState);
} else {
    initDrawerState();
}
