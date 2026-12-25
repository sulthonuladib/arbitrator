import { lister } from "@arbitrator/sdk";
import { Elysia } from "elysia";

export const listerClient = lister;

export const listerPlugin = new Elysia({ name: "lister" }).decorate(
    "lister",
    listerClient,
);
