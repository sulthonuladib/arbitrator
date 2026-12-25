import type { Settings } from "@arbitrator/contracts";

import { formatRupiahAmount } from "../../utils";
import { ariaInvalidHandler, FormErrorRegion } from "../components/FormErrors";
import { ChevronDownIcon } from "../components/icons";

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

const SettingsError = ({ message }: { message: string }) => (
    <div class="card w-full bg-base-100 shadow-sm">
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
    exchanges,
}: {
    name: string;
    exchanges: SettingsExchange[];
}) => (
    <details class="dropdown w-full" data-exchange-picker>
        <summary class="btn btn-outline w-full justify-between gap-2 font-normal">
            <span class="flex min-w-0 items-center gap-2">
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
        <ul class="dropdown-content menu z-50 mt-1 max-h-72 w-full flex-nowrap overflow-y-auto rounded-box border border-base-300 bg-base-100 p-2 shadow-2xl">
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
                        <span class="min-w-0 flex-1 truncate text-start">
                            {exchange.name}
                        </span>
                    </button>
                </li>
            ))}
        </ul>
        <input type="hidden" name={name} value="" data-exchange-input />
    </details>
);

export const RoutingSettings = ({
    settings,
    exchanges,
}: {
    settings: Settings;
    exchanges: SettingsExchange[];
}) => {
    const exchangeById = new Map(exchanges.map((row) => [row.id, row]));
    const disabled = settings.disabledRoutingPairs;

    return (
        <section id="routing-settings" class="flex flex-col gap-4">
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
                    class="grid grid-cols-1 gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] sm:items-end"
                >
                    <input type="hidden" name="action" value="disable" />
                    <ExchangePicker name="exchangeAId" exchanges={exchanges} />
                    <ExchangePicker name="exchangeBId" exchanges={exchanges} />
                    <button type="submit" class="btn sm:mb-0">
                        <span
                            id="routing-save-indicator"
                            class="htmx-indicator loading loading-spinner loading-xs"
                            aria-hidden="true"
                        ></span>
                        Disable route
                    </button>
                </form>
            )}

            {disabled.length > 0 ? (
                <div class="overflow-x-auto">
                    <table class="table table-sm w-full [&_td]:px-2 [&_th]:px-2">
                        <thead>
                            <tr>
                                <th
                                    scope="col"
                                    class="text-xs font-medium text-base-content/60"
                                >
                                    Exchange A
                                </th>
                                <th
                                    scope="col"
                                    class="text-xs font-medium text-base-content/60"
                                >
                                    Exchange B
                                </th>
                                <th scope="col" class="w-20 text-right">
                                    <span class="sr-only">Action</span>
                                </th>
                            </tr>
                        </thead>
                        <tbody>
                            {disabled.map((key) => {
                                const { aId, bId, a, b, aName, bName } =
                                    pairDisplay(key, exchangeById);

                                return (
                                    <tr>
                                        <td>
                                            <div class="flex min-w-0 items-center gap-2">
                                                <ExchangeAvatar
                                                    exchange={a}
                                                    class="size-6"
                                                />
                                                <span class="truncate text-sm font-medium">
                                                    {aName}
                                                </span>
                                            </div>
                                        </td>
                                        <td>
                                            <div class="flex min-w-0 items-center gap-2">
                                                <ExchangeAvatar
                                                    exchange={b}
                                                    class="size-6"
                                                />
                                                <span class="truncate text-sm font-medium">
                                                    {bName}
                                                </span>
                                            </div>
                                        </td>
                                        <td class="text-right">
                                            <form
                                                hx-patch="/settings/routing"
                                                hx-target="#routing-settings"
                                                hx-swap="outerHTML"
                                                data-hx-disable="find button[type=submit]"
                                                {...{
                                                    "hx-status:5xx":
                                                        "swap:none",
                                                }}
                                            >
                                                <input
                                                    type="hidden"
                                                    name="action"
                                                    value="enable"
                                                />
                                                <input
                                                    type="hidden"
                                                    name="exchangeAId"
                                                    value={String(aId)}
                                                />
                                                <input
                                                    type="hidden"
                                                    name="exchangeBId"
                                                    value={String(bId)}
                                                />
                                                <button
                                                    type="submit"
                                                    class="btn btn-ghost btn-xs text-error"
                                                >
                                                    Remove
                                                </button>
                                            </form>
                                        </td>
                                    </tr>
                                );
                            })}
                        </tbody>
                    </table>
                </div>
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
    <div class="flex flex-col gap-4">
        <div class="card w-full bg-base-100 shadow-sm">
            <div class="card-body gap-4 p-4 sm:p-6">
                <header>
                    <h2 class="card-title text-base">Search</h2>
                </header>

                <FormErrorRegion id="settings-error" />

                <form
                    id="volume-form"
                    hx-patch="/settings"
                    hx-swap="none"
                    hx-indicator="#volume-save-indicator"
                    data-hx-disable="find button[type=submit]"
                    {...{
                        "hx-status:422":
                            "target:#settings-error swap:innerHTML",
                        "hx-status:5xx": "swap:none",
                        "hx-on:settings-validation-error": ariaInvalidHandler(),
                    }}
                    class="flex flex-wrap items-end gap-3"
                >
                    <div class="flex min-w-0 flex-col gap-1.5">
                        <label
                            for="settings-minimum-volume"
                            class="text-sm font-medium"
                        >
                            Minimum search volume
                        </label>
                        <label class="input flex w-full items-center gap-2 sm:w-64">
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
                            <span class="text-sm text-base-content/60">
                                Rupiah
                            </span>
                        </label>
                        <span
                            id="settings-minimum-volume-error"
                            data-field-error="minimumSearchVolume"
                            class="text-sm text-error"
                            hidden
                        ></span>
                    </div>
                    <button type="submit" class="btn">
                        <span
                            id="volume-save-indicator"
                            class="htmx-indicator loading loading-spinner loading-xs"
                            aria-hidden="true"
                        ></span>
                        Save
                    </button>
                </form>
            </div>
        </div>

        <div class="card w-full bg-base-100 shadow-sm">
            <div class="card-body gap-4 p-4 sm:p-6">
                <header>
                    <h2 class="card-title text-base">Market routing</h2>
                </header>

                <RoutingSettings settings={settings} exchanges={exchanges} />
            </div>
        </div>
    </div>
);

export const SettingsPage = ({ data }: { data: SettingsData }) => (
    <section id="settings-panel" class="mx-auto w-full max-w-4xl">
        {data.ok ? (
            <SettingsBody settings={data.settings} exchanges={data.exchanges} />
        ) : (
            <SettingsError message={data.message} />
        )}
    </section>
);
