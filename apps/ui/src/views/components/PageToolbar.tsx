import type { PropsWithChildren } from "@kitajs/html";

import { SearchIcon } from "./icons";

type Props = PropsWithChildren<{
    /** Set on an htmx page response: the navbar is outside `#main-content`. */
    oob?: boolean;
}>;

/**
 * Navbar slot for the current page's controls. It shares the heading's row when
 * the navbar is wide enough (a container query, so an open sidebar counts) and
 * drops to its own row otherwise. An htmx page response must always send it,
 * empty when the page has no controls, or the previous page's would remain.
 */
export const PageToolbar = ({ oob, children }: Props) => (
    <div
        id="page-toolbar"
        class="order-last flex min-w-0 basis-full flex-wrap items-center gap-2 empty:hidden @3xl:order-none @3xl:ml-4 @3xl:flex-1"
        {...(oob ? { "hx-swap-oob": "true" } : {})}
    >
        {children}
    </div>
);

/** Search field of a filter form, with that form's request spinner inside. */
export const ToolbarSearch = ({
    label,
    value,
    indicatorId,
    class: className = "",
}: {
    label: string;
    value: string;
    indicatorId: string;
    class?: string;
}) => (
    <label class={`input input-sm min-w-0 flex-1 ${className}`}>
        <span class="sr-only" safe>
            {label}
        </span>
        <SearchIcon />
        <input
            type="search"
            name="search"
            value={value}
            placeholder="Search"
            autocomplete="off"
        />
        <span
            id={indicatorId}
            class="htmx-indicator loading loading-spinner loading-xs"
        ></span>
    </label>
);
