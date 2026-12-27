import { ChevronDownIcon, SearchIcon } from "./icons";

/**
 * A searchable, lazily loaded single-select combobox. The hidden input carries
 * the selected value for forms and htmx; `assets/scripts/combobox.ts` fetches
 * option pages from `endpoint` as the user types or scrolls.
 */
export const Combobox = ({
    id,
    name,
    label,
    endpoint,
    placeholder = "Search",
    value,
    valueLabel,
    emptyLabel,
    class: className = "",
    autofocus = false,
}: {
    id: string;
    name: string;
    label: string;
    endpoint: string;
    placeholder?: string;
    value?: string | number;
    valueLabel?: string;
    emptyLabel?: string;
    class?: string;
    autofocus?: boolean;
}) => {
    const listId = `${id}-listbox`;
    const hiddenValue = value === undefined ? "" : String(value);

    return (
        <div
            class={`combobox relative min-w-0 ${className}`}
            data-combobox="true"
            data-endpoint={endpoint}
            data-empty-label={emptyLabel}
        >
            <input
                type="hidden"
                name={name}
                value={hiddenValue}
                data-combobox-value="true"
            />
            <label class="input w-full bg-base-100">
                <span class="sr-only">{label}</span>
                <SearchIcon />
                <input
                    id={id}
                    type="text"
                    role="combobox"
                    aria-label={label}
                    aria-autocomplete="list"
                    aria-expanded="false"
                    aria-controls={listId}
                    autocomplete="off"
                    class="min-w-0 grow placeholder:text-base-content/70 placeholder:opacity-100 focus:border-transparent focus:ring-0 focus:outline-none"
                    placeholder={placeholder}
                    value={valueLabel ?? ""}
                    data-combobox-input="true"
                    data-autofocus={autofocus ? "true" : undefined}
                />
                <ChevronDownIcon class="size-4 shrink-0 opacity-50" />
            </label>
        </div>
    );
};

export type ComboboxOptionItem = {
    value: string;
    label: string;
    detail?: string;
    logo?: string;
};

/** Server-rendered option page consumed by the combobox script. */
export const ComboboxOptions = ({
    items,
    nextPage,
    emptyMessage,
}: {
    items: ComboboxOptionItem[];
    nextPage?: number;
    emptyMessage: string;
}) => (
    <>
        {items.length === 0 ? (
            <li
                role="presentation"
                data-combobox-empty="true"
                class="px-3 py-2 text-sm text-base-content/70"
            >
                {emptyMessage}
            </li>
        ) : (
            items.map((item) => (
                <li
                    role="option"
                    data-value={item.value}
                    data-label={item.label}
                    data-detail={item.detail ?? ""}
                    data-logo={item.logo ?? ""}
                    class="flex cursor-pointer items-center gap-2 rounded-field px-3 py-2 text-sm hover:bg-base-200"
                >
                    {item.logo ? (
                        <img
                            src={item.logo}
                            alt=""
                            loading="lazy"
                            class="size-5 shrink-0 rounded-full object-contain"
                        />
                    ) : null}
                    <span class="min-w-0 flex-1">
                        <span class="block truncate font-medium">
                            {item.label}
                        </span>
                        {item.detail ? (
                            <span class="block truncate font-mono text-xs text-base-content/70">
                                {item.detail}
                            </span>
                        ) : null}
                    </span>
                </li>
            ))
        )}
        {nextPage ? (
            <li
                role="presentation"
                data-combobox-next={String(nextPage)}
                hidden
            ></li>
        ) : null}
    </>
);
