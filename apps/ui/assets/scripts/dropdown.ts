function closeDropdowns(except?: Element) {
    for (const dropdown of document.querySelectorAll<HTMLDetailsElement>(
        "details.dropdown[open]",
    )) {
        if (except && dropdown.contains(except)) continue;
        dropdown.removeAttribute("open");
    }
}

document.addEventListener("click", (event) => {
    const target = event.target instanceof Element ? event.target : null;

    if (!target) return;

    const option = target.closest("[data-set-theme]");

    option?.closest("details")?.removeAttribute("open");

    const current = target.closest("details.dropdown");

    if (!current) {
        closeDropdowns();

        return;
    }

    closeDropdowns(current);
});

document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;

    closeDropdowns();
});
