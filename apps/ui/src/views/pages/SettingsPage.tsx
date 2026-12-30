import type { Settings } from "@arbitrator/contracts";

import { formatRupiahAmount } from "../../utils";
import { ariaInvalidHandler, FormErrorRegion } from "../components/FormErrors";
import { ChevronDownIcon, ExchangeIcon } from "../components/icons";

export type SettingsExchange = {
    id: number;
    name: string;
    slug: string;
    logo: string;
    baseCurrency: "usdt" | "idr";
};

export type SettingsData =
    | { ok: true; settings: Settings; exchanges: SettingsExchange[] }
    | { ok: false; message: string };

function pairIds(key: string) {
    const [aId, bId] = key.split(":").map(Number);

    return { aId: aId!, bId: bId! };
}

function pairDisplay(key: string, exchangeById: Map<number, SettingsExchange>) {
    const { aId, bId } = pairIds(key);

    const entries = [
        { id: aId, exchange: exchangeById.get(aId) },
        { id: bId, exchange: exchangeById.get(bId) },
    ];

    const nameOf = (entry: (typeof entries)[number]) =>
        entry.exchange?.name ?? `Exchange #${String(entry.id)}`;

    entries.sort((left, right) => nameOf(left).localeCompare(nameOf(right)));

    const first = entries[0]!;
    const second = entries[1]!;

    return {
        aId: first.id,
        bId: second.id,
        a: first.exchange,
        b: second.exchange,
        aName: nameOf(first),
        bName: nameOf(second),
        label: `${nameOf(first)} ↔ ${nameOf(second)}`,
    };
}

type RoutePair = ReturnType<typeof pairDisplay>;

const SettingsError = ({ message }: { message: string }) => (
    <div class="card mx-auto w-full max-w-3xl bg-base-100 shadow-sm">
        <div class="card-body gap-4 p-4 sm:p-6">
            <div class="alert alert-error" role="alert">
                <div>
                    <p class="font-medium">Unable to load settings.</p>
                    <p class="text-sm opacity-80" safe>
                        {message}
                    </p>
                </div>
            </div>
            <div>
                <button
                    type="button"
                    class="btn btn-sm"
                    hx-get="/settings/panel"
                    hx-target="#settings-panel"
                    hx-swap="outerHTML"
                >
                    Try again
                </button>
            </div>
        </div>
    </div>
);

const ExchangeAvatar = ({
    exchange,
    class: className = "size-5",
    ring = false,
}: {
    exchange: SettingsExchange | undefined;
    class?: string;
    ring?: boolean;
}) =>
    exchange ? (
        <span class="avatar shrink-0">
            <span
                class={`mask mask-circle block bg-base-300 ${className} ${
                    ring ? "ring-2 ring-base-100" : ""
                }`}
            >
                <img src={exchange.logo} alt="" loading="lazy" />
            </span>
        </span>
    ) : (
        <span
            class={`mask mask-circle block shrink-0 bg-base-300 ${className}`}
            aria-hidden="true"
        ></span>
    );

const ExchangePicker = ({
    name,
    label,
    exchanges,
}: {
    name: string;
    label: string;
    exchanges: SettingsExchange[];
}) => (
    <details class="dropdown w-full" data-exchange-picker>
        <summary class="btn btn-outline w-full justify-between gap-2 border-base-content/20 font-normal">
            <span class="flex min-w-0 items-center gap-2">
                <span class="sr-only" safe>{`${label}:`}</span>
                <img
                    data-exchange-icon
                    alt=""
                    class="mask mask-circle size-5 shrink-0"
                    hidden
                />
                <span data-exchange-label class="truncate text-base-content/60">
                    Select exchange
                </span>
            </span>
            <ChevronDownIcon class="size-4 shrink-0 opacity-60" />
        </summary>
        <ul class="dropdown-content menu z-50 mt-1 max-h-72 w-full flex-nowrap overflow-y-auto overscroll-contain rounded-box border border-base-300 bg-base-100 p-2 shadow-2xl">
            {exchanges.map((exchange) => (
                <li>
                    <button
                        type="button"
                        data-exchange-option
                        data-value={String(exchange.id)}
                        data-name={exchange.name}
                        data-logo={exchange.logo}
                        class="disabled:cursor-not-allowed disabled:opacity-40"
                    >
                        <ExchangeAvatar exchange={exchange} />
                        <span class="min-w-0 flex-1 truncate text-start" safe>
                            {exchange.name}
                        </span>
                    </button>
                </li>
            ))}
        </ul>
        <input type="hidden" name={name} value="" data-exchange-input />
    </details>
);

/** The spinner is out of flow, so the label stays centered while it is hidden. */
const SubmitButton = ({
    label,
    indicatorId,
    class: className,
}: {
    label: string;
    indicatorId: string;
    class: string;
}) => (
    <button type="submit" class={`btn relative px-8 ${className}`}>
        <span
            id={indicatorId}
            class="htmx-indicator loading loading-spinner loading-xs absolute left-2"
            aria-hidden="true"
        ></span>
        {label}
    </button>
);

const SettingCard = ({
    title,
    description,
    children,
}: {
    title: string;
    description: string;
    children: JSX.Element;
}) => (
    <div class="card bg-base-100 shadow-sm">
        <div class="card-body gap-4 p-4 sm:p-6">
            <header>
                <h2 class="text-base font-semibold">{title}</h2>
                <p class="mt-1 text-sm text-base-content/70">{description}</p>
            </header>
            {children}
        </div>
    </div>
);

const RouteExchange = ({
    exchange,
    name,
}: {
    exchange: SettingsExchange | undefined;
    name: string;
}) => (
    <span class="flex min-w-0 items-center gap-1.5 sm:gap-2">
        <ExchangeAvatar exchange={exchange} class="size-5 sm:size-6" />
        <span class="min-w-0 text-sm font-medium wrap-anywhere" safe>
            {name}
        </span>
    </span>
);

/** One disabled pair, read as a route: both exchanges, then its way back on. */
const DisabledRoute = ({ aId, bId, a, b, aName, bName, label }: RoutePair) => (
    <li class="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)_auto] items-center gap-1.5 px-2 py-2 sm:grid-cols-[9rem_auto_minmax(0,1fr)_auto] sm:gap-4 sm:px-4">
        <RouteExchange exchange={a} name={aName} />
        <span class="text-base-content/60">
            <ExchangeIcon />
        </span>
        <RouteExchange exchange={b} name={bName} />
        <form
            hx-patch="/settings/routing"
            hx-target="#routing-settings"
            hx-swap="outerHTML"
            data-hx-disable="find button[type=submit]"
            {...{ "hx-status:5xx": "swap:none" }}
        >
            <input type="hidden" name="action" value="enable" />
            <input type="hidden" name="exchangeAId" value={String(aId)} />
            <input type="hidden" name="exchangeBId" value={String(bId)} />
            <button
                type="submit"
                class="btn btn-outline btn-sm border-base-content/20 max-sm:px-2"
                aria-label={`Enable route ${label}`}
            >
                Enable
            </button>
        </form>
    </li>
);

export const RoutingSettings = ({
    settings,
    exchanges,
    focus = false,
}: {
    settings: Settings;
    exchanges: SettingsExchange[];
    /** Set after a change: the swap removes the button that had the focus. */
    focus?: boolean;
}) => {
    const exchangeById = new Map(exchanges.map((row) => [row.id, row]));

    const disabled = settings.disabledRoutingPairs
        .map((key) => pairDisplay(key, exchangeById))
        .sort((left, right) => left.label.localeCompare(right.label));

    return (
        <section
            id="routing-settings"
            aria-label="Disabled routes"
            tabindex="-1"
            {...(focus ? { autofocus: true } : {})}
            class="flex min-w-0 flex-col gap-4 outline-none"
        >
            <FormErrorRegion id="routing-error" />

            {exchanges.length < 2 ? (
                <p class="text-sm text-base-content/60">
                    Add at least two exchanges first.
                </p>
            ) : (
                <form
                    id="routing-disable-form"
                    hx-patch="/settings/routing"
                    hx-target="#routing-settings"
                    hx-swap="outerHTML"
                    hx-indicator="#routing-save-indicator"
                    data-hx-disable="find button[type=submit]"
                    data-disabled-pairs={settings.disabledRoutingPairs.join(
                        " ",
                    )}
                    {...{
                        "hx-status:422": "target:#routing-error swap:innerHTML",
                        "hx-status:5xx": "swap:none",
                    }}
                    class="grid items-center gap-3 sm:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)_auto]"
                >
                    <input type="hidden" name="action" value="disable" />
                    <ExchangePicker
                        name="exchangeAId"
                        label="First exchange"
                        exchanges={exchanges}
                    />
                    <span class="hidden text-base-content/60 sm:block">
                        <ExchangeIcon />
                    </span>
                    <ExchangePicker
                        name="exchangeBId"
                        label="Second exchange"
                        exchanges={exchanges}
                    />
                    <SubmitButton
                        label="Disable route"
                        indicatorId="routing-save-indicator"
                        class="btn-outline border-base-content/20"
                    />
                </form>
            )}

            {disabled.length > 0 ? (
                <div class="flex flex-col gap-2">
                    <h3 class="text-sm font-medium text-base-content/70">
                        Disabled routes{" "}
                        <span class="tabular-nums">({disabled.length})</span>
                    </h3>
                    <ul class="divide-y divide-base-content/10 rounded-box border border-base-content/10">
                        {disabled.map((pair) => (
                            <DisabledRoute {...pair} />
                        ))}
                    </ul>
                </div>
            ) : exchanges.length >= 2 ? (
                <p class="text-sm text-base-content/70">
                    No disabled routes. Every exchange pair can produce signals.
                </p>
            ) : null}
        </section>
    );
};

const SettingsBody = ({
    settings,
    exchanges,
}: {
    settings: Settings;
    exchanges: SettingsExchange[];
}) => (
    <div class="mx-auto flex w-full max-w-3xl flex-col gap-3 sm:gap-4 sm:py-3">
        <SettingCard
            title="Minimum search volume"
            description="The smallest trade that signals look for."
        >
            <form
                id="volume-form"
                hx-patch="/settings"
                hx-target="#settings-minimum-volume-error"
                hx-swap="innerHTML"
                hx-indicator="#volume-save-indicator"
                data-hx-disable="find button[type=submit]"
                {...{
                    "hx-status:422":
                        "target:#settings-minimum-volume-error swap:innerHTML",
                    "hx-status:5xx": "swap:none",
                    "hx-on:settings-validation-error": ariaInvalidHandler(),
                }}
                class="flex flex-col gap-3 sm:flex-row sm:items-start"
            >
                <div class="flex min-w-0 flex-col flex-1 gap-1.5">
                    <label class="input flex w-full items-center gap-2 has-[[aria-invalid=true]]:input-error">
                        <span class="sr-only">Minimum search volume</span>
                        <input
                            id="settings-minimum-volume"
                            name="minimumSearchVolume"
                            type="text"
                            inputmode="numeric"
                            autocomplete="off"
                            required
                            data-rupiah-input="true"
                            value={formatRupiahAmount(
                                settings.minimumSearchVolume,
                            )}
                            aria-describedby="settings-minimum-volume-error"
                            class="min-w-0 grow tabular-nums"
                        />
                        <span class="text-sm text-base-content/60">Rupiah</span>
                    </label>
                    <p
                        id="settings-minimum-volume-error"
                        class="text-sm text-error empty:hidden"
                    ></p>
                </div>
                <SubmitButton
                    label="Save"
                    indicatorId="volume-save-indicator"
                    class="btn-primary"
                />
            </form>
        </SettingCard>

        <SettingCard
            title="Market routing"
            description="Disabled pairs produce no signals in either direction."
        >
            <RoutingSettings settings={settings} exchanges={exchanges} />
        </SettingCard>
    </div>
);

export const SettingsPage = ({ data }: { data: SettingsData }) => (
    <section id="settings-panel" class="w-full">
        {data.ok ? (
            <SettingsBody settings={data.settings} exchanges={data.exchanges} />
        ) : (
            <SettingsError message={data.message} />
        )}
    </section>
);
