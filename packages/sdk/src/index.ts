import { env } from "@arbitrator/env-loader";
import type { App } from "@arbitrator/lister/app";
import { treaty } from "@elysia/eden";

export const lister = treaty<App>(env.LISTER_URL);

export { formatEdenError } from "./errors";
