/**
 * Selection state for the workers table's bulk start/stop actions. Rows are
 * morphed in place by the status socket, so the selected slugs live here and
 * are re-applied after every swap. The markup still carries real checkboxes
 * named `slugs`; this script only keeps the count, select-all and disabled
 * states honest.
 */
const selected = new Set<string>();

const SELECT = "[data-worker-select]";
const SELECT_ALL = "[data-worker-select-all]";
const BULK_ACTION = "[data-worker-bulk-start], [data-worker-bulk-stop]";
const SELECTED_COUNT = "[data-worker-selected-count]";

function selectableBoxes(): HTMLInputElement[] {
    return [
        ...document.querySelectorAll<HTMLInputElement>(
            `${SELECT}:not(:disabled)`,
        ),
    ];
}

function sync() {
    const boxes = [...document.querySelectorAll<HTMLInputElement>(SELECT)];
    const available = new Set<string>();

    for (const box of boxes) {
        if (box.disabled) {
            box.checked = false;
            continue;
        }

        available.add(box.value);

        if (!selected.has(box.value)) box.checked = false;
    }

    for (const slug of selected) {
        if (!available.has(slug)) selected.delete(slug);
    }

    for (const box of boxes) {
        if (!box.disabled) box.checked = selected.has(box.value);
    }

    const selectable = selectableBoxes();
    const chooseAll = document.querySelector<HTMLInputElement>(SELECT_ALL);

    if (chooseAll) {
        const chosen = selectable.filter((box) => selected.has(box.value));
        chooseAll.disabled = selectable.length === 0;
        chooseAll.checked =
            selectable.length > 0 && chosen.length === selectable.length;
        chooseAll.indeterminate =
            chosen.length > 0 && chosen.length < selectable.length;
    }

    const count = document.querySelector<HTMLElement>(SELECTED_COUNT);

    if (count) count.textContent = String(selected.size);

    const hasSelection = selected.size > 0;

    for (const button of document.querySelectorAll<HTMLButtonElement>(
        BULK_ACTION,
    )) {
        button.disabled = !hasSelection;
    }
}

document.addEventListener("change", (event) => {
    const target = event.target;

    if (!(target instanceof HTMLInputElement)) return;

    if (target.matches(SELECT_ALL)) {
        if (target.checked) {
            for (const box of selectableBoxes()) selected.add(box.value);
        } else {
            selected.clear();
        }

        sync();

        return;
    }

    if (!target.matches(SELECT)) return;

    if (target.checked) selected.add(target.value);
    else selected.delete(target.value);
    sync();
});

document.addEventListener("DOMContentLoaded", sync);

document.addEventListener("htmx:after:swap", sync);

document.addEventListener("htmx:after:settle", sync);

document.addEventListener("htmx:after:process", sync);

sync();
