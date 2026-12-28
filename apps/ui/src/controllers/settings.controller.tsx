import type { ExchangeSelect } from "@arbitrator/lister/types";
import { Elysia, redirect, status, t } from "elysia";

import { BaseLayout } from "../helpers/BaseLayout";
import type { AppClients } from "../plugins/clients";
import { clientsPlugin } from "../plugins/clients";
import { htmx } from "../plugins/htmx";
import { apiErrorMessage, exchangePairKey, parseRupiahAmount } from "../utils";
import { ValidationErrorList } from "../views/components/FormErrors";
import { PageHeading } from "../views/components/PageHeading";
import { PageToolbar } from "../views/components/PageToolbar";
import {
    RoutingSettings,
    SettingsPage,
    type SettingsData,
    type SettingsExchange,
} from "../views/pages/SettingsPage";

const settingsForm = t.Object({
    minimumSearchVolume: t.Optional(t.String()),
});

const routingForm = t.Object({
    action: t.Optional(t.String()),
    exchangeAId: t.Optional(t.String()),
    exchangeBId: t.Optional(t.String()),
});

async function loadExchanges(
    lister: AppClients["lister"],
): Promise<SettingsExchange[] | undefined> {
    const { data, error } = await lister.exchange.get({
        // The lister schema declares these defaults on the server.
        query: {
            page: 1,
            limit: -1,
            search: "",
            searchBy: "name",
            orderBy: "name",
            order: "asc",
        },
    });

    if (error || !data) return undefined;

    return data.data.map(
        ({ id, name, slug, logo, baseCurrency }: ExchangeSelect) => ({
            id,
            name,
            slug,
            logo,
            baseCurrency,
        }),
    );
}

async function loadSettings(
    lister: AppClients["lister"],
): Promise<SettingsData> {
    const [result, exchanges] = await Promise.all([
        lister.settings.get(),
        loadExchanges(lister),
    ]);

    if (result.error || !result.data || !exchanges) {
        return {
            ok: false,
            message:
                apiErrorMessage(result.error) ??
                (exchanges === undefined
                    ? "Unable to load exchanges."
                    : "Unable to load settings."),
        };
    }

    return { ok: true, settings: result.data, exchanges };
}

function positiveInteger(value: string | undefined): number | undefined {
    const parsed = Number(value);

    return Number.isInteger(parsed) && parsed > 0 ? parsed : undefined;
}

export const SettingsController = new Elysia({
    name: "settings",
    tags: ["settings"],
})
    .use(clientsPlugin)
    .use(htmx())

    .get("/settings", async ({ hx, lister }) => {
        const data = await loadSettings(lister);

        if (!hx.isHTMX) {
            return (
                <BaseLayout title="Arbitrator - Settings" heading="Settings">
                    <SettingsPage data={data} />
                </BaseLayout>
            );
        }

        return (
            <>
                <PageHeading heading="Settings" oob />
                <PageToolbar oob />
                <title>Settings</title>
                <SettingsPage data={data} />
            </>
        );
    })

    .get("/settings/panel", async ({ hx, lister }) => {
        if (!hx.isHTMX) return redirect("/settings");

        return <SettingsPage data={await loadSettings(lister)} />;
    })

    .patch(
        "/settings",
        {
            body: settingsForm,
        },
        async ({ body, hx, lister }) => {
            const amount = parseRupiahAmount(body.minimumSearchVolume);

            if (amount === undefined) {
                const messages = [
                    {
                        field: "minimumSearchVolume",
                        message: "Enter a whole Rupiah amount of at least 1.",
                    },
                ];

                hx.triggerEvent({
                    "settings-validation-error": {
                        fields: messages.map(({ field }) => field),
                    },
                });

                return status(422, <ValidationErrorList messages={messages} />);
            }

            const { error } = await lister.settings.patch({
                minimumSearchVolume: amount,
            });

            if (error) {
                hx.reswap("none");
                hx.triggerEvent({
                    "make-toast": {
                        level: "error",
                        message: "Unable to save. Try again.",
                    },
                });

                return status(502, "");
            }

            hx.triggerEvent({
                "make-toast": { level: "success", message: "Saved" },
            });

            return status(200, "");
        },
    )

    .patch(
        "/settings/routing",
        {
            body: routingForm,
        },
        async ({ body, hx, lister }) => {
            const action = body.action === "enable" ? "enable" : "disable";
            const aId = positiveInteger(body.exchangeAId);
            const bId = positiveInteger(body.exchangeBId);

            if (aId === undefined || bId === undefined || aId === bId) {
                hx.triggerEvent({
                    "routing-validation-error": { fields: [] },
                });

                return status(
                    422,
                    <ValidationErrorList
                        messages={[
                            {
                                field: "",
                                message: "Select two different exchanges.",
                            },
                        ]}
                    />,
                );
            }

            const [current, exchanges] = await Promise.all([
                lister.settings.get(),
                loadExchanges(lister),
            ]);

            if (current.error || !current.data || !exchanges) {
                hx.reswap("none");
                hx.triggerEvent({
                    "make-toast": {
                        level: "error",
                        message: "Unable to load settings. Try again.",
                    },
                });

                return status(502, "");
            }

            const key = exchangePairKey(aId, bId);
            const next = new Set(current.data.disabledRoutingPairs);

            if (action === "disable") next.add(key);
            else next.delete(key);

            const { data, error } = await lister.settings.patch({
                disabledRoutingPairs: [...next],
            });

            if (error || !data) {
                hx.reswap("none");
                hx.triggerEvent({
                    "make-toast": {
                        level: "error",
                        message: "Unable to save routing. Try again.",
                    },
                });

                return status(502, "");
            }

            hx.triggerEvent({
                "make-toast": {
                    level: "success",
                    message:
                        action === "disable"
                            ? "Route disabled"
                            : "Route enabled",
                },
            });

            return <RoutingSettings settings={data} exchanges={exchanges} />;
        },
    );
