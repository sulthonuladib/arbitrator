import { Elysia } from "elysia";

import { publishMetadataChanged } from "../events";

export const eventsPlugin = new Elysia({ name: "events" }).decorate("events", {
    publishMetadataChanged,
});
