import {
    toElysiaSchema as convertDrizzleSchema,
    type LegacyTypeBoxSchema,
} from "@arbitrator/elysia-kit";
import { t } from "elysia";
import {
    IsArray,
    IsCodec,
    IsObject,
    IsString,
    IsUnion,
    type TProperties,
    type TSchema,
    type TSchemaOptions,
    type TUnsafe,
} from "typebox";

/**
 * An Elysia v2 TypeBox schema that carries its static type explicitly.
 *
 * [`toElysiaSchema`] converts a runtime `drizzle-typebox` tree (TypeBox 0.34)
 * into a TypeBox v1 schema, which means its declared return type is `any`. Used
 * bare, `Static<typeof schema>` would collapse to `unknown` and the whole
 * repository layer would lose its types.
 *
 * `TUnsafe` is TypeBox v1's escape hatch for exactly this: `Static`,
 * `StaticEncode` and `StaticDecode` all read `~unsafe` straight back, and
 * Elysia's `UnwrapSchema` treats it as a TypeBox schema, so routes, OpenAPI and
 * Eden keep their types. The marker is type-level only — the value stays the
 * real `t.Object` built by the converter, so validation and serialisation are
 * unchanged.
 */
export type TypedSchema<T> = TUnsafe<T>;

/**
 * JSON Schema for a timestamp column: `string` / `date-time`.
 *
 * Drizzle hands the repository `Date` instances (`timestamp({ mode: "date" })`),
 * so the schema is a codec: the document and the validation side stay an ISO
 * string, and Elysia encodes the `Date` on the way out of the handler.
 *
 * Caveat: a codec in a **response** schema used to make the Elysia AOT bundle
 * crash at startup in `elysia@2.0.0-rc.0` (`The superclass is not a
 * constructor`, a module ordering bug). That is fixed in rc.6 — lister now
 * ships an AOT bundle and the encoded dates come back as ISO strings — but the
 * codec is still the right shape for the schema either way.
 */
export const isoDateTimeSchema = t.Encode(
    t.String({ format: "date-time" }),
    // SAFETY: this codec is only placed on drizzle `timestamp({ mode: "date" })`
    // columns (see `withIsoDateEncoding`), whose values are always `Date`.
    (value) => (value as Date).toISOString(),
);

function isIsoDateString(schema: TSchema): boolean {
    return (
        IsString(schema) &&
        "format" in schema &&
        schema.format === "date-time" &&
        !IsCodec(schema)
    );
}

/** Swap every ISO date-time string in the tree for the `Date` codec. */
function withIsoDateEncoding(schema: TSchema): TSchema {
    if (isIsoDateString(schema)) return isoDateTimeSchema;

    if (IsObject(schema)) {
        for (const [key, property] of Object.entries(schema.properties)) {
            schema.properties[key] = withIsoDateEncoding(property);
        }
    } else if (IsArray(schema)) {
        schema.items = withIsoDateEncoding(schema.items);
    } else if (IsUnion(schema)) {
        schema.anyOf = schema.anyOf.map(withIsoDateEncoding);
    }

    return schema;
}

/**
 * Convert a `drizzle-typebox` schema (`createSelectSchema` /
 * `createInsertSchema` / `createUpdateSchema`) into an Elysia v2 schema and
 * pair it with the drizzle-inferred static type.
 *
 * Every drizzle-generated schema must go through this: Elysia v2 validates with
 * `typebox@1` and throws `"body" is not a schema` for a raw 0.34 tree.
 */
export function fromDrizzle<T>(schema: LegacyTypeBoxSchema): TypedSchema<T> {
    // SAFETY: the converted tree validates the drizzle table's columns, and `T`
    // is the drizzle-inferred type of the same table (see `TypedSchema`).
    return withIsoDateEncoding(convertDrizzleSchema(schema)) as TypedSchema<T>;
}

/** Re-declare the static type of a composed or hand-built Elysia `t` schema. */
export function typedSchema<T>(schema: TSchema): TypedSchema<T> {
    // SAFETY: callers pass the schema whose validated shape `T` describes;
    // `TypedSchema` only re-declares the static type (see its doc).
    return schema as TypedSchema<T>;
}

/**
 * Object-schema `extend`: reuse every property of `base` and add `extra`.
 *
 * TypeBox v1 has no `.extend`, and `t.Intersect` is the wrong tool here: it
 * documents the body as `allOf` and refuses to validate a member that carries an
 * encode codec (the timestamp columns), so the base properties are spread into a
 * single object instead. No field list is written by hand — `required` is
 * re-derived from the properties' own optional markers.
 */
export function extendSchema<T>(
    base: TSchema,
    extra: TProperties,
): TypedSchema<T> {
    if (!IsObject(base)) throw new Error("extendSchema needs an object schema");

    const schema: TSchema = t.Object({ ...base.properties, ...extra });

    // SAFETY: `T` is the caller's declared type of `base` plus `extra`, the
    // exact property set of the object built here.
    return schema as TypedSchema<T>;
}

/**
 * Enum of the given string literals.
 *
 * Uses `t.UnionEnum`, **not** `t.Union([t.Literal(...)])`: a union of literals
 * anywhere in a response schema reorders Elysia's emitted modules and the AOT
 * bundle dies at startup with `The superclass is not a constructor`
 * (elysiajs/elysia#2024). `t.UnionEnum` is AOT-safe and validates the same set.
 */
export function literalUnion(
    keys: readonly string[],
    options?: TSchemaOptions,
) {
    const [first, ...rest] = keys;

    if (first === undefined) throw new Error("literalUnion needs a key");

    return t.UnionEnum([first, ...rest], options);
}
