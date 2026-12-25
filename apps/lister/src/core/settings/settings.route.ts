import { settingsSchema, settingsUpdateSchema } from "@arbitrator/contracts";
import { Elysia } from "elysia";

import { eventsPlugin } from "../../plugins/events";
import { SettingsStore } from "./settings";

export const settingsRoutes = new Elysia({
    name: "settings",
    prefix: "/settings",
    tags: ["settings"],
})
    .use(eventsPlugin)
    .get(
        "",
        {
            response: { 200: settingsSchema },
            detail: { summary: "Read runtime settings" },
        },
        async () => await SettingsStore.get(),
    )
    .patch(
        "",
        {
            body: settingsUpdateSchema,
            response: { 200: settingsSchema },
            detail: { summary: "Update runtime settings" },
        },
        async ({ body, events }) => {
            const settings = await SettingsStore.update(body);

            // Routing changes need the sender reconciler to re-subscribe and
            // rewrite the persisted opportunity legs.
            void events.publishMetadataChanged({
                entity: "settings",
                action: "updated",
            });

            return settings;
        },
    );
