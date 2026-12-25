import { t } from "elysia";
import type { Static } from "typebox";

export const messageSchema = t.Object({ message: t.String() });

export type Message = Static<typeof messageSchema>;
