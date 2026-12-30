import type { PropsWithChildren } from "@kitajs/html";

/** Active-filter count; list responses refresh it through an `hx-partial`. */
export const FilterCount = ({ id, count }: { id: string; count: number }) => (
    <span id={id} class="tabular-nums empty:hidden">
        {count > 0 ? `(${count})` : ""}
    </span>
);

/** Secondary filters of a toolbar form, folded away to keep it on one row. */
export const FilterDropdown = ({
    countId,
    count,
    children,
}: PropsWithChildren<{ countId: string; count: number }>) => (
    <details class="dropdown dropdown-end [&:not([open])>.dropdown-content]:hidden">
        <summary class="btn btn-outline btn-sm border-base-content/20">
            Filters
            <FilterCount id={countId} count={count} />
        </summary>
        <div class="dropdown-content z-50 mt-2 flex w-64 flex-col gap-3 rounded-box border border-base-300 bg-base-100 p-3 shadow-2xl">
            {children}
        </div>
    </details>
);

/** One checkbox row inside a `FilterDropdown`; children hold its count. */
export const FilterOption = ({
    name,
    value,
    label,
    checked,
    children,
}: PropsWithChildren<{
    name: string;
    value: string;
    label: string;
    checked: boolean;
}>) => (
    <label class="flex cursor-pointer items-center gap-2 text-sm">
        <input
            type="checkbox"
            class="checkbox checkbox-sm"
            name={name}
            value={value}
            checked={checked}
        />
        <span class="flex-1" safe>
            {label}
        </span>
        {children}
    </label>
);
