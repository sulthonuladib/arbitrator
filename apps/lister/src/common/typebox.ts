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

export type TypedSchema<T> = TUnsafe<T>;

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

export function literalUnion(
    keys: readonly string[],
    options?: TSchemaOptions,
) {
    const [first, ...rest] = keys;

    if (first === undefined) throw new Error("literalUnion needs a key");

    return t.UnionEnum([first, ...rest], options);
}
