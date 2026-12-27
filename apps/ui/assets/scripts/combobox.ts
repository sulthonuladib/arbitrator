/**
 * Searchable, lazily loaded single-select combobox. Markup comes from
 * `Combobox.tsx`; option pages are plain `<li role="option">` fragments with
 * an optional `[data-combobox-next]` marker for the next page.
 */
const debounceMs = 250;

let openState: {
    root: HTMLElement;
    panel: HTMLElement;
    close: () => void;
    reposition: () => void;
} | null = null;

type OptionItem = {
    value: string;
    label: string;
    detail: string;
    logo: string;
};

function parseOption(el: Element): OptionItem | null {
    if (!(el instanceof HTMLElement)) return null;
    const value = el.dataset.value;
    const label = el.dataset.label;

    if (value === undefined || label === undefined) return null;

    return {
        value,
        label,
        detail: el.dataset.detail ?? "",
        logo: el.dataset.logo ?? "",
    };
}

function initCombobox(root: HTMLElement) {
    if (root.dataset.comboboxReady === "1") return;
    root.dataset.comboboxReady = "1";

    const hidden = root.querySelector<HTMLInputElement>(
        "[data-combobox-value]",
    );

    const input = root.querySelector<HTMLInputElement>("[data-combobox-input]");
    const endpoint = root.dataset.endpoint;

    if (!hidden || !input || !endpoint) return;

    const form = root.closest("form");

    const submit = form?.querySelector<HTMLButtonElement>(
        "[data-combobox-submit]",
    );

    const syncSubmit = () => {
        if (submit) submit.disabled = hidden.value === "";
    };

    syncSubmit();

    const listId = input.getAttribute("aria-controls");
    document
        .querySelectorAll(`#${CSS.escape(listId ?? `${input.id}-listbox`)}`)
        .forEach((el) => el.remove());
    const panel = document.createElement("ul");
    panel.id = listId ?? `${input.id}-listbox`;
    panel.setAttribute("role", "listbox");
    panel.className =
        "combobox-panel fixed z-[70] hidden max-h-64 min-w-56 flex-nowrap overflow-y-auto overscroll-contain rounded-box border border-base-300 bg-base-100 p-1 shadow-2xl empty:hidden";
    panel.style.width = "min(28rem, calc(100vw - 1rem))";
    const overlayHost = root.closest("dialog") ?? document.body;
    overlayHost.appendChild(panel);

    let query = "";
    let nextPage: number | null = null;
    let loading = false;
    let loaded = false;
    let emptyMessage = root.dataset.emptyLabel ?? "No matches";
    let items: OptionItem[] = [];
    let active = -1;
    let requestSeq = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const isOpen = () => !panel.classList.contains("hidden");

    const renderItems = () => {
        panel.replaceChildren();
        items.forEach((item, index) => {
            const li = document.createElement("li");
            li.setAttribute("role", "option");
            li.dataset.value = item.value;
            li.dataset.label = item.label;
            li.dataset.detail = item.detail;
            li.dataset.logo = item.logo;
            li.className =
                "flex cursor-pointer items-center gap-2 rounded-field px-3 py-2 text-sm hover:bg-base-200";

            if (index === active) li.classList.add("bg-base-200");

            if (item.value === hidden.value) {
                li.setAttribute("aria-selected", "true");
                li.classList.add("bg-primary/10");
            }

            if (item.logo) {
                const img = document.createElement("img");
                img.src = item.logo;
                img.alt = "";
                img.loading = "lazy";
                img.className = "size-5 shrink-0 rounded-full object-contain";
                li.appendChild(img);
            }

            const text = document.createElement("span");
            text.className = "min-w-0 flex-1";
            const label = document.createElement("span");
            label.className = "block truncate font-medium";
            label.textContent = item.label;
            text.appendChild(label);

            if (item.detail) {
                const detail = document.createElement("span");
                detail.className =
                    "block truncate font-mono text-xs text-base-content/70";
                detail.textContent = item.detail;
                text.appendChild(detail);
            }

            li.appendChild(text);
            panel.appendChild(li);
        });

        if (loaded && items.length === 0 && !loading) {
            const empty = document.createElement("li");
            empty.setAttribute("role", "presentation");
            empty.className = "px-3 py-2 text-sm text-base-content/70";
            empty.textContent = emptyMessage;
            panel.appendChild(empty);
        }

        if (loading) {
            const busy = document.createElement("li");
            busy.setAttribute("role", "presentation");
            busy.className =
                "flex items-center gap-2 px-3 py-2 text-xs text-base-content/70";
            const spinner = document.createElement("span");
            spinner.className = "loading loading-spinner loading-xs";
            busy.appendChild(spinner);
            busy.appendChild(document.createTextNode("Loading…"));
            panel.appendChild(busy);
        }
    };

    const load = async (page: number, append: boolean) => {
        const seq = ++requestSeq;
        loading = true;
        renderItems();
        const url = new URL(endpoint, window.location.origin);
        url.searchParams.set("search", query);
        url.searchParams.set("page", String(page));

        try {
            const response = await fetch(url, {
                headers: { "HX-Request": "true" },
            });

            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            const html = await response.text();

            if (seq !== requestSeq) return;
            const template = document.createElement("template");
            template.innerHTML = html;

            const parsed = Array.from(template.content.children)
                .map(parseOption)
                .filter((item): item is OptionItem => item !== null);

            items = append ? items.concat(parsed) : parsed;

            const emptyEl = template.content.querySelector<HTMLElement>(
                "[data-combobox-empty]",
            );

            if (emptyEl?.textContent) {
                emptyMessage = emptyEl.textContent.trim();
            }

            nextPage = Number(
                template.content.querySelector<HTMLElement>(
                    "[data-combobox-next]",
                )?.dataset.comboboxNext ?? "",
            );

            if (!Number.isInteger(nextPage) || nextPage <= 0) nextPage = null;
            loaded = true;
        } catch {
            if (seq !== requestSeq) return;
            items = [];
            nextPage = null;
            loaded = true;
            emptyMessage = "Unable to load options. Try again.";
        } finally {
            if (seq === requestSeq) {
                loading = false;
                renderItems();
            }
        }
    };

    const place = () => {
        const rect =
            input.closest("label")?.getBoundingClientRect() ??
            input.getBoundingClientRect();

        const width = Math.min(
            448,
            Math.max(rect.width, 224),
            window.innerWidth - 16,
        );

        const left = Math.max(
            8,
            Math.min(rect.left, window.innerWidth - width - 8),
        );

        const below = window.innerHeight - rect.bottom;
        const above = rect.top;

        const space = Math.max(
            120,
            Math.min(
                256,
                (below >= 180 || below >= above ? below : above) - 12,
            ),
        );

        panel.style.width = `${width}px`;
        panel.style.left = `${left}px`;
        panel.style.maxHeight = `${space}px`;

        if (below < 180 && above > below) {
            panel.style.top = "";
            panel.style.bottom = `${window.innerHeight - rect.top + 4}px`;
        } else {
            panel.style.bottom = "";
            panel.style.top = `${rect.bottom + 4}px`;
        }
    };

    const position = () => {
        if (isOpen()) place();
    };

    const open = () => {
        if (!isOpen()) {
            openState?.close();

            if (!panel.isConnected) overlayHost.appendChild(panel);
            input.setAttribute("aria-expanded", "true");
            place();
            panel.classList.remove("hidden");
            openState = { root, panel, close, reposition: position };
        } else {
            place();
        }

        if (!loaded && !loading) void load(1, false);
    };

    const close = () => {
        if (!isOpen()) return;
        panel.classList.add("hidden");
        panel.remove();
        input.setAttribute("aria-expanded", "false");
        input.removeAttribute("aria-activedescendant");
        active = -1;

        if (openState?.root === root) openState = null;
    };

    const highlight = (index: number) => {
        if (items.length === 0) return;
        active = Math.max(0, Math.min(items.length - 1, index));

        const options = Array.from(
            panel.querySelectorAll<HTMLElement>('[role="option"]'),
        );

        options.forEach((el, i) => {
            el.classList.toggle("bg-base-200", i === active);
        });
        options[active]?.scrollIntoView({ block: "nearest" });
    };

    const choose = (item: OptionItem | undefined) => {
        if (!item) return;
        hidden.value = item.value;
        input.value = item.label;
        loaded = false;
        items = [];
        close();
        input.focus();
        syncSubmit();
        root.dispatchEvent(new Event("change", { bubbles: true }));
    };

    const refresh = (value: string) => {
        query = value.trim();
        active = -1;
        items = [];
        nextPage = null;
        loaded = false;
        emptyMessage = root.dataset.emptyLabel ?? "No matches";
        void load(1, false);
    };

    input.addEventListener("click", open);
    input.addEventListener("input", () => {
        open();
        clearTimeout(timer);
        timer = setTimeout(() => refresh(input.value), debounceMs);
    });
    input.addEventListener("keydown", (event) => {
        if (event.key === "ArrowDown") {
            event.preventDefault();
            open();
            highlight(active + 1);
        } else if (event.key === "ArrowUp") {
            event.preventDefault();
            highlight(active - 1);
        } else if (event.key === "Enter") {
            if (!isOpen()) return;
            event.preventDefault();
            choose(items[active >= 0 ? active : 0]);
        } else if (event.key === "Escape") {
            if (!isOpen()) return;
            event.preventDefault();
            event.stopPropagation();
            close();
        } else if (event.key === "Tab") {
            close();
        }
    });
    panel.addEventListener("mousedown", (event) => event.preventDefault());
    panel.addEventListener("click", (event) => {
        const option =
            event.target instanceof Element
                ? event.target.closest<HTMLElement>('[role="option"]')
                : null;

        if (!option) return;

        const item = items.find(
            (entry) => entry.value === option.dataset.value,
        );

        choose(item);
    });
    panel.addEventListener("scroll", () => {
        if (
            loading ||
            nextPage === null ||
            panel.scrollTop + panel.clientHeight < panel.scrollHeight - 32
        ) {
            return;
        }

        void load(nextPage, true);
    });
    root.addEventListener("focusout", () => {
        close();
    });
    root.addEventListener("change", () => {
        const selected = items.find((item) => item.value === hidden.value);

        if (selected) input.value = selected.label;
    });
}

function initComboboxes(root: ParentNode = document) {
    if (root instanceof HTMLElement && root.matches("[data-combobox]")) {
        initCombobox(root);
    }

    root.querySelectorAll<HTMLElement>("[data-combobox]").forEach(initCombobox);
}

document.addEventListener(
    "close",
    (event) => {
        if (!(event.target instanceof HTMLDialogElement)) return;

        if (openState && event.target.contains(openState.root))
            openState.close();
        event.target
            .querySelectorAll(".combobox-panel")
            .forEach((panel) => panel.remove());
    },
    true,
);

document.addEventListener("mousedown", (event) => {
    if (!openState) return;

    if (event.target instanceof Node && openState.root.contains(event.target))
        return;

    if (event.target instanceof Node && openState.panel?.contains(event.target))
        return;
    openState.close();
});

window.addEventListener("resize", () => {
    if (openState) openState.reposition();
});

document.addEventListener(
    "scroll",
    (event) => {
        if (!openState) return;

        if (
            event.target instanceof Node &&
            openState.panel?.contains(event.target)
        )
            return;
        openState.reposition();
    },
    true,
);

let initQueued = false;

function scheduleInitComboboxes() {
    if (initQueued) return;
    initQueued = true;
    requestAnimationFrame(() => {
        initQueued = false;
        initComboboxes();
    });
}

document.addEventListener("htmx:after:swap", scheduleInitComboboxes);

document.addEventListener("htmx:after:settle", scheduleInitComboboxes);

document.addEventListener("DOMContentLoaded", () => initComboboxes());

if (document.readyState !== "loading") initComboboxes();
