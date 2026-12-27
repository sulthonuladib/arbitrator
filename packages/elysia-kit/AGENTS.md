# packages/elysia-kit

Shared Elysia v2 schema plumbing: converts `drizzle-typebox` output to the
TypeBox v1 schemas Elysia validates with, and provides the legacy zod→OpenAPI
JSON Schema mapper.

## API

```ts
import { toElysiaSchema } from "@arbitrator/elysia-kit";
import { createInsertSchema, createSelectSchema } from "drizzle-typebox";

export const exchangeSelectSchema = toElysiaSchema(
    createSelectSchema(exchange),
);
export const exchangeInsertSchema = t.Omit(
    toElysiaSchema(createInsertSchema(exchange)),
    ["createdAt", "updatedAt"],
);
```

- `toElysiaSchema(schema)` — maps Drizzle TypeBox 0.34 shapes to Elysia/typebox@1:
  `Date` → `t.String({ format: "date-time" })`; `anyOf`/`oneOf` → `t.Union`
  (pgEnums); keeps `minimum`/`maximum` (numeric query coercion); non-required
  properties → `t.Optional`.
- `zodToJsonSchema` / `openapiZodMap` — legacy `openapi({ mapJsonSchema:
  openapiZodMap })` mapper. Sets `unrepresentable: "any"` and maps `z.date()` to
  date-time so OpenAPI doesn't drop whole response documents.
- Also exports `JsonValue`, `LegacyTypeBoxSchema`.

## Rules

- Use `t.Omit` / `t.Pick` / `t.Partial` / `t.Intersect` for composition (TypeBox
  schemas are plain objects, no `.omit()`).
- Never pass raw `drizzle-typebox` output straight to an Elysia route — it's
  TypeBox 0.34 and throws `"body" is not a schema`.
- Service-specific OpenAPI config (title/tags) stays in each app's `src/app.ts`.
- Runtime deps: `elysia` catalog (for `t`), `typebox`, `zod` (`catalog:core`).
