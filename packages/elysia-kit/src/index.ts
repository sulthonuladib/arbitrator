export {
    type JsonValue,
    type LegacyTypeBoxSchema,
    toElysiaSchema,
} from "./typebox";

import { z } from "zod";

export function zodToJsonSchema(schema: z.ZodType) {
    return z.toJSONSchema(schema, {
        unrepresentable: "any",
        override: (context) => {
            if (context.zodSchema instanceof z.ZodDate) {
                context.jsonSchema.type = "string";
                context.jsonSchema.format = "date-time";
            }
        },
    });
}

/** Ready-to-spread `mapJsonSchema` option: `openapi({ mapJsonSchema: openapiZodMap })`. */
export const openapiZodMap = { zod: zodToJsonSchema };
