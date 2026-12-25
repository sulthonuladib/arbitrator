import { t } from "elysia";
import type { TProperties, TSchema } from "typebox";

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
