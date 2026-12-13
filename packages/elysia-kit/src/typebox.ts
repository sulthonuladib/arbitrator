import { t } from "elysia";
import type { TProperties, TSchema } from "typebox";

/**
 * Structural shape of a TypeBox 0.34 schema, which is what
 * `drizzle-typebox` emits. It is *not* the `typebox@1` shape Elysia v2 accepts
 * (`~kind` vs the old `Symbol(TypeBox.Kind)`), so it must be converted.
 */
/** A JSON Schema literal value (`const`, `enum` members, `default`). */
export type JsonValue =
    | string
    | number
    | boolean
    | null
    | JsonValue[]
    | { [key: string]: JsonValue };

export interface LegacyTypeBoxSchema {
    type?: string;
    properties?: { [key: string]: LegacyTypeBoxSchema };
    required?: readonly string[];
    items?: LegacyTypeBoxSchema;
    anyOf?: LegacyTypeBoxSchema[];
    oneOf?: LegacyTypeBoxSchema[];
    const?: JsonValue;
    enum?: readonly JsonValue[];
    format?: string;
    pattern?: string;
    minLength?: number;
    maxLength?: number;
    minimum?: number;
    maximum?: number;
    exclusiveMinimum?: number;
    exclusiveMaximum?: number;
    multipleOf?: number;
    default?: JsonValue;
    description?: string;
    additionalProperties?: boolean | LegacyTypeBoxSchema;
}

const passthroughOptions = [
    "default",
    "description",
    "minimum",
    "maximum",
    "exclusiveMinimum",
    "exclusiveMaximum",
    "minLength",
    "maxLength",
    "pattern",
    "format",
    "multipleOf",
] as const;

type PassthroughKey = (typeof passthroughOptions)[number];

/** The validation/documentation options carried over to the new schema. */
type SchemaOptions = Pick<LegacyTypeBoxSchema, PassthroughKey>;

function copyOption<K extends PassthroughKey>(
    to: SchemaOptions,
    from: LegacyTypeBoxSchema,
    key: K,
): void {
    if (from[key] !== undefined) to[key] = from[key];
}

function optionsOf(schema: LegacyTypeBoxSchema): SchemaOptions {
    const options: SchemaOptions = {};

    for (const key of passthroughOptions) copyOption(options, schema, key);

    return options;
}

type LiteralValue = string | number | boolean;

/** `const` values `t.Literal` can express (not null, objects or arrays). */
function isLiteralValue(value: JsonValue | undefined): value is LiteralValue {
    return (
        typeof value === "string" ||
        typeof value === "number" ||
        typeof value === "boolean"
    );
}

/** Enum members `t.UnionEnum` accepts. */
function isEnumValue(value: JsonValue): value is string | number {
    return typeof value === "string" || typeof value === "number";
}

/**
 * Convert a `drizzle-typebox` (TypeBox 0.34) schema into Elysia v2 `t` schema.
 *
 * Why this exists: `drizzle-typebox@1.0.0-beta` still depends on
 * `@sinclair/typebox` 0.34, while Elysia v2 validates with `typebox@1`. Passing
 * a 0.34 object straight to a route throws `"body" is not a schema` at
 * registration time, so every schema the drizzle helpers produce goes through
 * here first.
 *
 * Mapping notes:
 * - `Date` becomes an ISO `string` with `format: "date-time"` — JSON carries
 *   timestamps as strings, and this keeps the OpenAPI document accurate.
 * - `anyOf` / `oneOf` become `t.Union`, so a pgEnum arrives as a literal union.
 * - `integer`/`number` keep their `minimum` / `maximum` bounds, which is what
 *   makes Elysia coerce numeric query strings correctly.
 * - Objects mark non-`required` properties as `t.Optional`, matching JSON
 *   semantics (drizzle's DB defaults show up as optional insert fields).
 */
/**
 * The values of `anyOf`/`oneOf` when every member is a single constant, which
 * is how pgEnums and TypeBox 0.34 unions of literals arrive.
 */
function literalValues(
    members: LegacyTypeBoxSchema[],
): JsonValue[] | undefined {
    const values: JsonValue[] = [];

    for (const member of members) {
        if (member.const !== undefined) {
            values.push(member.const);
            continue;
        }

        if (Array.isArray(member.enum) && member.enum.length === 1) {
            values.push(member.enum[0]);
            continue;
        }

        return undefined;
    }

    return values.length > 0 ? values : undefined;
}

/**
 * `t.UnionEnum`, not `t.Union([t.Literal(…), …])`.
 *
 * `t.Union` of literals in a **response** schema crashed every AOT bundle in
 * `elysia@2.0.0-rc.0` (the union changed Elysia's module emission order and the
 * bundle died at startup with `The superclass is not a constructor` —
 * elysiajs/elysia#2024). rc.6 fixed it, so `t.Union` is safe again; `t.UnionEnum`
 * stays because it validates the same value set, is AOT-safe by construction, and
 * emits a cleaner JSON Schema `enum`. Unions wider than a constant set still fall
 * back to `t.Union`.
 */
function enumSchema(values: readonly JsonValue[]): TSchema {
    const [first, ...rest] = values.filter(isEnumValue);

    if (first === undefined) return t.Never();

    return t.UnionEnum([first, ...rest]);
}

export function toElysiaSchema(schema: LegacyTypeBoxSchema): TSchema {
    if (Array.isArray(schema.anyOf) || Array.isArray(schema.oneOf)) {
        const members = (schema.anyOf ?? schema.oneOf)!;
        const values = literalValues(members);

        if (values) return enumSchema(values);

        return t.Union(members.map((member) => toElysiaSchema(member)));
    }

    if (Array.isArray(schema.enum)) return enumSchema(schema.enum);

    if (schema.const === null) return t.Null();

    if (isLiteralValue(schema.const)) return t.Literal(schema.const);

    const options = optionsOf(schema);

    switch (schema.type) {
        case "object": {
            const required = new Set(schema.required ?? []);
            const properties: TProperties = {};

            for (const [key, value] of Object.entries(
                schema.properties ?? {},
            )) {
                const converted = toElysiaSchema(value);
                properties[key] = required.has(key)
                    ? converted
                    : t.Optional(converted);
            }

            const closed = schema.additionalProperties === false;

            return t.Object(
                properties,
                closed ? { ...options, additionalProperties: false } : options,
            );
        }

        case "array":
            return t.Array(
                schema.items ? toElysiaSchema(schema.items) : t.Unknown(),
                options,
            );
        case "string":
            return t.String(options);
        case "integer":
            return t.Integer(options);
        case "number":
            return t.Number(options);
        case "boolean":
            return t.Boolean(options);
        case "null":
            return t.Null();
        case "Date":
            return t.String({ ...options, format: "date-time" });
        default:
            return t.Any(options);
    }
}
