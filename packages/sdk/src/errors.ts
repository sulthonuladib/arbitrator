import { Type } from "typebox";
import { Value } from "typebox/value";

/** Eden reports a failed call as `{ status, value }`. */
const EdenErrorSchema = Type.Object({ value: Type.Unknown() });

/** lister answers errors with `{ message }`. */
const MessageBodySchema = Type.Object({ message: Type.String() });

/** Render an Eden failure (or anything thrown) readably for a log line. */
export function formatEdenError(cause: unknown): string {
    if (!Value.Check(EdenErrorSchema, cause)) return String(cause);
    const { value } = cause;

    if (value === undefined || value === null) return String(cause);

    if (Value.Check(MessageBodySchema, value)) return value.message;

    if (Value.Check(Type.String(), value)) return value;

    return JSON.stringify(value);
}
