import { lister } from "@arbitrator/sdk";
import { Elysia } from "elysia";

import { senderClient } from "../sender.client";

export const clientsPlugin = new Elysia({ name: "clients" }).decorate({
    lister,
    sender: senderClient,
});

export type AppClients = {
    lister: typeof lister;
    sender: typeof senderClient;
};
