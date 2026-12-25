const PICKER = "[data-exchange-picker]";
const ROUTING_FORM = "#routing-disable-form";

function pairKey(a: number, b: number): string {
    return a < b ? `${a}:${b}` : `${b}:${a}`;
}

function pickerValue(picker: HTMLElement): string {
    return (
        picker.querySelector<HTMLInputElement>("[data-exchange-input]")
            ?.value ?? ""
    );
}

function updatePickerOptions(form: HTMLElement) {
    const pickers = [...form.querySelectorAll<HTMLElement>(`${PICKER}`)];

    if (pickers.length < 2) return;

    const disabledPairs = new Set(
        (form.dataset.disabledPairs ?? "").split(/\s+/).filter(Boolean),
    );

    const values = pickers.map(pickerValue);

    for (let index = 0; index < pickers.length; index += 1) {
        const picker = pickers[index]!;
        const other = Number(values[1 - index]);
        const hasOther = Number.isInteger(other) && other > 0;

        for (const option of picker.querySelectorAll<HTMLButtonElement>(
            "[data-exchange-option]",
        )) {
            const value = Number(option.dataset.value);
            const sameExchange = hasOther && value === other;

            const alreadyDisabled =
                hasOther && disabledPairs.has(pairKey(value, other));

            const disabled = sameExchange || alreadyDisabled;

            option.disabled = disabled;
            option.title = sameExchange
                ? "Already selected"
                : alreadyDisabled
                  ? "Already disabled"
                  : "";
        }
    }
}

function closePickers() {
    for (const open of document.querySelectorAll<HTMLElement>(
        `${PICKER}[open]`,
    )) {
        open.removeAttribute("open");
    }
}

document.addEventListener("click", (event) => {
    const target = event.target instanceof Element ? event.target : null;

    if (!target) return;

    const option = target.closest<HTMLButtonElement>("[data-exchange-option]");
    const picker = option?.closest<HTMLElement>(PICKER) ?? null;

    if (option && picker) {
        if (option.disabled) {
            event.preventDefault();

            return;
        }

        const input = picker.querySelector<HTMLInputElement>(
            "[data-exchange-input]",
        );

        const label = picker.querySelector<HTMLElement>(
            "[data-exchange-label]",
        );

        const icon = picker.querySelector<HTMLImageElement>(
            "[data-exchange-icon]",
        );

        const value = option.dataset.value ?? "";
        const name = option.dataset.name ?? "";
        const logo = option.dataset.logo ?? "";

        if (input) input.value = value;

        if (label) {
            label.textContent = name;
            label.classList.remove("text-base-content/60");
        }

        if (icon) {
            icon.src = logo;
            icon.hidden = false;
        }

        picker.removeAttribute("open");
        event.preventDefault();

        const form = picker.closest<HTMLElement>(ROUTING_FORM);

        if (form) updatePickerOptions(form);

        return;
    }

    if (target.closest(PICKER)) return;

    closePickers();
});

document.addEventListener(
    "toggle",
    (event) => {
        const picker = event.target;

        if (!(picker instanceof HTMLDetailsElement)) return;

        if (!picker.matches(PICKER) || !picker.open) return;

        closePickers();
        picker.setAttribute("open", "");

        const form = picker.closest<HTMLElement>(ROUTING_FORM);

        if (form) updatePickerOptions(form);
    },
    true,
);

document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;

    const open = document.querySelector<HTMLDetailsElement>(`${PICKER}[open]`);

    if (!open) return;

    open.removeAttribute("open");
    open.querySelector<HTMLElement>("summary")?.focus();
});

function syncAll() {
    for (const form of document.querySelectorAll<HTMLElement>(ROUTING_FORM)) {
        updatePickerOptions(form);
    }
}

document.addEventListener("DOMContentLoaded", syncAll);

document.addEventListener("htmx:after:swap", syncAll);

document.addEventListener("htmx:after:settle", syncAll);

document.addEventListener("htmx:after:process", syncAll);

syncAll();
