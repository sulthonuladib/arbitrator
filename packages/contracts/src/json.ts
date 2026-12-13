/**
 * Any value `JSON.parse` (or a structured clone of plain data) can produce.
 * The honest type for untrusted wire data before it is checked against a
 * schema: precise enough to traverse, without pretending to know the shape.
 */
export type JsonValue =
    | string
    | number
    | boolean
    | null
    | JsonValue[]
    | { [key: string]: JsonValue };

export type JsonObject = { [key: string]: JsonValue };
