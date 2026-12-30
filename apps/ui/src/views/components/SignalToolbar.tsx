import type { ExchangeSelect } from "@arbitrator/lister/types";
import type { PropsWithChildren } from "@kitajs/html";

import {
    MAX_PANES,
    MINIMUM_PROFITS,
    minimumProfitLabel,
    SIGNAL_ROUTES,
    SIGNAL_VOLUMES,
    type SignalOrderBy,
    type SignalPane,
    type SignalRoute,
    type SignalVolume,
    volumeLabel,
} from "../pages/signal-panes";
import {
    ChevronDownIcon,
    ColumnsIcon,
    LargeGridIcon,
    MotionIcon,
    SmallGridIcon,
    VolumeIcon,
    VolumeOffIcon,
    XIcon,
} from "./icons";
import type { CardView } from "./SignalCard";

/** Links a list to its filters in the navbar. */
export const controlsId = (index: number) => `signal-controls-${index + 1}`;

const ORDER_BY_OPTIONS: Array<{ value: SignalOrderBy; label: string }> = [
    { value: "profitPercentage", label: "Profit %" },
    { value: "profitVolume", label: "Profit volume" },
];

const OrderBySelect = ({
    orderBy,
    class: className,
}: {
    orderBy: SignalOrderBy;
    class: string;
}) => (
    <label class={`select select-sm ${className}`}>
        <span class="sr-only">Sort by</span>
        <select name="orderBy">
            {ORDER_BY_OPTIONS.map((option) => (
                <option
                    value={option.value}
                    selected={orderBy === option.value}
                >
                    {option.label}
                </option>
            ))}
        </select>
    </label>
);

const VolumeSelect = ({
    volume,
    class: className,
}: {
    volume: SignalVolume;
    class: string;
}) => (
    <label class={`select select-sm ${className}`}>
        <span class="sr-only">Search</span>
        <select name="volume">
            {SIGNAL_VOLUMES.map(({ key, label }) => (
                <option value={key} selected={volume === key}>
                    {label}
                </option>
            ))}
        </select>
    </label>
);

const MinimumProfitSelect = ({
    minimumProfit,
    class: className,
}: {
    minimumProfit: number;
    class: string;
}) => (
    <label class={`select select-sm ${className}`}>
        <span class="sr-only">Minimum profit in rupiah</span>
        <select name="minimumProfit">
            {MINIMUM_PROFITS.map(({ value, label }) => (
                <option
                    value={String(value)}
                    selected={minimumProfit === value}
                >
                    {label}
                </option>
            ))}
        </select>
    </label>
);

const VolumeLabel = ({ volume }: { volume: SignalVolume }) => (
    <span data-signal-volume-label="true">{volumeLabel(volume)}</span>
);

/** Whether a list shows this route; no selection means all four. */
const showsRoute = (routes: SignalRoute[], key: SignalRoute) =>
    routes.length === 0 || routes.includes(key);

const RouteOptions = ({ routes }: { routes: SignalRoute[] }) => (
    <>
        {SIGNAL_ROUTES.map((route) => (
            <li>
                <label class="flex cursor-pointer items-center gap-2">
                    <input
                        type="checkbox"
                        name="route"
                        value={route.key}
                        class="checkbox checkbox-sm"
                        checked={showsRoute(routes, route.key)}
                    />
                    <span
                        class={`signal-${route.key} signal-bg size-2.5 shrink-0 rounded-full`}
                        aria-hidden="true"
                    ></span>
                    <span>Rute {route.letter}</span>
                    <span class="ml-auto text-xs font-normal opacity-60">
                        {route.label}
                    </span>
                </label>
            </li>
        ))}
    </>
);

const RouteCount = ({ routes }: { routes: SignalRoute[] }) => (
    <span data-signal-route-count="true">
        {routes.length > 0 ? ` (${routes.length}/${SIGNAL_ROUTES.length})` : ""}
    </span>
);

const ExchangeOptions = ({
    hide,
    exchanges,
}: {
    hide: string[];
    exchanges: ExchangeSelect[];
}) =>
    exchanges.length === 0 ? (
        <li class="px-3 py-2 text-sm opacity-60">No exchanges yet</li>
    ) : (
        <>
            {exchanges.map((exchange) => (
                <li>
                    <label class="flex cursor-pointer items-center gap-2">
                        <input
                            type="checkbox"
                            name="hide"
                            value={exchange.slug}
                            class="checkbox checkbox-sm"
                            checked={hide.includes(exchange.slug)}
                        />
                        <img
                            src={exchange.logo}
                            alt=""
                            loading="lazy"
                            class="size-4 rounded-full object-contain"
                        />
                        <span class="truncate" safe>
                            {exchange.name}
                        </span>
                    </label>
                </li>
            ))}
        </>
    );

const HideCount = ({ hide }: { hide: string[] }) => (
    <span data-signal-hide-count="true">
        {hide.length > 0 ? ` (${hide.length})` : ""}
    </span>
);

type FilterProps = {
    pane: SignalPane;
    index: number;
    exchanges: ExchangeSelect[];
};

const FilterForm = ({
    index,
    children,
}: PropsWithChildren<{ index: number }>) => (
    <form
        id={controlsId(index)}
        data-signal-controls="true"
        onsubmit="return false"
        class="flex min-w-0 flex-wrap items-center gap-1 sm:gap-2"
    >
        {children}
    </form>
);

/** A lone list has the navbar to itself, so each filter gets a button. */
const ListFilters = ({ pane, index, exchanges }: FilterProps) => (
    <FilterForm index={index}>
        <OrderBySelect
            orderBy={pane.orderBy}
            class="w-27 max-sm:ps-2 @[70rem]:w-36"
        />
        <details class="dropdown [&:not([open])>.dropdown-content]:hidden">
            <summary
                class="btn btn-outline btn-sm gap-1 max-sm:px-2"
                title="Search and minimum profit"
            >
                <VolumeLabel volume={pane.volume} />
                <span aria-hidden="true">·</span>
                <span data-signal-minimum-label="true">
                    {minimumProfitLabel(pane.minimumProfit)}
                </span>
            </summary>
            <div class="dropdown-content z-50 flex w-56 flex-col gap-1 rounded-box border border-base-300 bg-base-100 p-2 shadow-2xl">
                <VolumeSelect volume={pane.volume} class="w-full" />
                <MinimumProfitSelect
                    minimumProfit={pane.minimumProfit}
                    class="w-full"
                />
            </div>
        </details>
        <details class="dropdown [&:not([open])>.dropdown-content]:hidden">
            <summary class="btn btn-outline btn-sm max-sm:px-2">
                Exchanges
                <HideCount hide={pane.hide} />
            </summary>
            <ul class="dropdown-content menu z-50 max-h-96 w-60 flex-nowrap overflow-y-auto rounded-box border border-base-300 bg-base-100 p-2 shadow-2xl">
                <ExchangeOptions hide={pane.hide} exchanges={exchanges} />
            </ul>
        </details>
        <details class="dropdown dropdown-end [&:not([open])>.dropdown-content]:hidden">
            <summary class="btn btn-outline btn-sm max-sm:px-2">
                Routes
                <RouteCount routes={pane.routes} />
            </summary>
            <ul class="dropdown-content menu z-50 w-64 flex-nowrap rounded-box border border-base-300 bg-base-100 p-2 shadow-2xl">
                <RouteOptions routes={pane.routes} />
            </ul>
        </details>
    </FilterForm>
);

/** Whether a list can be heard: off if it, or the whole page, is muted. */
const AlarmState = () => (
    <>
        <span
            class="group-has-[[name=mute]:checked]/list:hidden in-data-signal-silent:hidden"
            title="Alarm on"
        >
            <span class="sr-only">Alarm on</span>
            <VolumeIcon class="size-3.5" />
        </span>
        <span
            class="hidden opacity-60 group-has-[[name=mute]:checked]/list:block in-data-signal-silent:block"
            title="Alarm off"
        >
            <span class="sr-only">Alarm off</span>
            <VolumeOffIcon class="size-3.5" />
        </span>
    </>
);

/**
 * Lists side by side get one menu each, in the same order, with the filters as
 * submenus. The button shows the list's routes in their cards' colours, and
 * `signal-split.ts` outlines the list while its menu is open.
 */
const ListMenu = ({ pane, index, exchanges }: FilterProps) => (
    <FilterForm index={index}>
        <details
            data-signal-menu="true"
            class="group/list dropdown [&:not([open])>.dropdown-content]:hidden"
        >
            <summary
                class="btn btn-outline btn-sm gap-1 px-2"
                title={`Filters of list ${index + 1}`}
            >
                <span class="sr-only">List {index + 1}, routes</span>
                {SIGNAL_ROUTES.map((route) => (
                    <span
                        data-signal-route-chip={route.key}
                        hidden={!showsRoute(pane.routes, route.key)}
                        class={`signal-${route.key} signal-bg grid size-5 place-items-center rounded-sm text-xs`}
                    >
                        {route.letter}
                    </span>
                ))}
                <span class="text-xs font-normal">
                    <VolumeLabel volume={pane.volume} />
                </span>
                <AlarmState />
                <ChevronDownIcon class="size-3.5 opacity-60" />
            </summary>
            <div class="dropdown-content z-50 mt-1 max-h-[calc(100dvh-6rem)] w-64 overflow-y-auto rounded-box border border-base-300 bg-base-100 p-2 shadow-2xl">
                <VolumeSelect volume={pane.volume} class="mb-1 w-full" />
                <MinimumProfitSelect
                    minimumProfit={pane.minimumProfit}
                    class="mb-1 w-full"
                />
                <OrderBySelect orderBy={pane.orderBy} class="mb-1 w-full" />
                <ul class="menu w-full flex-nowrap p-0">
                    <li>
                        <details open>
                            <summary>
                                <span>
                                    Routes
                                    <RouteCount routes={pane.routes} />
                                </span>
                            </summary>
                            <ul>
                                <RouteOptions routes={pane.routes} />
                            </ul>
                        </details>
                    </li>
                    <li>
                        <details>
                            <summary>
                                <span>
                                    Hide exchanges
                                    <HideCount hide={pane.hide} />
                                </span>
                            </summary>
                            <ul>
                                <ExchangeOptions
                                    hide={pane.hide}
                                    exchanges={exchanges}
                                />
                            </ul>
                        </details>
                    </li>
                    <li>
                        <label class="flex cursor-pointer items-center gap-2">
                            <VolumeOffIcon />
                            <span class="flex-1">Mute this list's alarm</span>
                            <input
                                type="checkbox"
                                name="mute"
                                class="toggle toggle-sm"
                                checked={pane.muted}
                            />
                        </label>
                    </li>
                    <li>
                        <button type="button" data-signal-close="true">
                            <XIcon />
                            Close this list
                        </button>
                    </li>
                </ul>
            </div>
        </details>
    </FilterForm>
);

const CARD_VIEWS: Array<{
    value: CardView;
    label: string;
    Icon: () => JSX.Element;
}> = [
    { value: "comfortable", label: "Comfortable cards", Icon: LargeGridIcon },
    { value: "compact", label: "Compact cards", Icon: SmallGridIcon },
];

/** Saved on the device; `card-view.ts` marks the choice once this is shown. */
const CardViewToggle = () => (
    <div class="join" role="radiogroup" aria-label="Card size">
        {CARD_VIEWS.map(({ value, label, Icon }) => (
            <label
                class="btn btn-sm btn-square join-item has-checked:btn-primary has-focus-visible:outline-2"
                title={label}
            >
                <input
                    type="radio"
                    name="card-view"
                    value={value}
                    class="sr-only"
                    aria-label={label}
                    autocomplete="off"
                />
                <Icon />
            </label>
        ))}
    </div>
);

/** Saved on the device like the size, and on until someone turns it off. */
const CardMotionToggle = () => (
    <label
        class="btn btn-sm btn-square has-checked:btn-primary has-focus-visible:outline-2"
        title="Animate cards when they move or change size"
    >
        <input
            type="checkbox"
            name="card-motion"
            class="sr-only"
            aria-label="Animate cards"
            autocomplete="off"
            checked
        />
        <MotionIcon />
    </label>
);

const AlarmControls = () => (
    <div class="flex items-center gap-1 sm:gap-2">
        <button
            id="signal-audio-mute"
            type="button"
            class="btn btn-ghost btn-sm btn-square"
            aria-label="Mute signal alarm"
            aria-pressed="false"
            title="Mute signal alarm"
        >
            <VolumeIcon class="signal-audio-sound size-4" />
            <VolumeOffIcon class="signal-audio-muted hidden size-4" />
        </button>
        <label class="flex items-center gap-2">
            <span class="sr-only">Signal alarm volume</span>
            <input
                id="signal-audio-volume"
                type="range"
                min="0"
                max="100"
                step="5"
                value="50"
                class="range range-xs w-12 @[70rem]:w-24"
            />
        </label>
        <output
            id="signal-audio-volume-value"
            for="signal-audio-volume"
            class="hidden w-9 text-xs font-bold tabular-nums opacity-70 @[70rem]:block"
        >
            50%
        </output>
    </div>
);

/** The navbar slot: every list's filters, then what the lists share. */
export const SignalToolbar = ({
    panes,
    exchanges,
}: {
    panes: SignalPane[];
    exchanges: ExchangeSelect[];
}) => {
    const Filters = panes.length === 1 ? ListFilters : ListMenu;

    return (
        <>
            {panes.map((pane, index) => (
                <Filters pane={pane} index={index} exchanges={exchanges} />
            ))}
            <div class="ml-auto flex items-center gap-1 sm:gap-2">
                {/* Phones have no room for lists side by side. */}
                <button
                    id="signal-split"
                    type="button"
                    class="btn btn-outline btn-sm max-sm:hidden"
                    title="Add a list beside this one"
                    disabled={panes.length >= MAX_PANES}
                >
                    <ColumnsIcon />
                    Split
                </button>
                <CardViewToggle />
                <CardMotionToggle />
                <AlarmControls />
            </div>
        </>
    );
};
