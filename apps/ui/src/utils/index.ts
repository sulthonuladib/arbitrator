import { t } from "elysia";
import { IsObject, type Static, type TSchema, Type } from "typebox";
import { Value } from "typebox/value";

export const dateFormatter = new Intl.DateTimeFormat(undefined, {
    dateStyle: "long",
    timeStyle: "short",
});

export function getElapsedTime(date: Date) {
    const seconds = Math.floor((Date.now() - date.getTime()) / 1000);

    const intervals = {
        year: 31536000,
        month: 2592000,
        week: 604800,
        day: 86400,
        hour: 3600,
        minute: 60,
        second: 1,
    };

    for (const [unit, secondsInUnit] of Object.entries(intervals)) {
        const interval = Math.floor(seconds / secondsInUnit);

        if (interval >= 1) {
            return `${interval} ${unit}${interval === 1 ? "" : "s"} ago`;
        }
    }

    return "just now";
}

export function capitalizeFirstLetter(str: string) {
    return str
        .split(" ")
        .map((word) => {
            return word.charAt(0).toUpperCase() + word.slice(1);
        })
        .join(" ");
}

const FIELD_LABELS = new Map([
    ["id", "ID"],
    ["cmcId", "CMC ID"],
    ["baseCurrency", "Base currency"],
    ["registeredOnCmc", "Registered on CMC"],
    ["createdAt", "Created at"],
    ["updatedAt", "Updated at"],
]);

export function fieldLabel(key: string): string {
    return FIELD_LABELS.get(key) ?? capitalizeFirstLetter(key);
}

export function createPushURL<
    T extends Record<string, string | number | undefined>,
>(url: string, kv: T): string {
    const params = Object.entries(kv)
        .map(([key, value]) => `${key}=${value || ""}`)
        .join("&");

    return `${url}?${params}`;
}

export function timeAgo(date: Date) {
    const rtf = new Intl.RelativeTimeFormat("en", { numeric: "auto" });
    const seconds = (date.getTime() - new Date().getTime()) / 1000;

    const units: [Intl.RelativeTimeFormatUnit, number][] = [
        ["year", 60 * 60 * 24 * 365],
        ["month", 60 * 60 * 24 * 30],
        ["day", 60 * 60 * 24],
        ["hour", 60 * 60],
        ["minute", 60],
        ["second", 1],
    ];

    for (const [unit, value] of units) {
        if (Math.abs(seconds) >= value || unit === "second") {
            return rtf.format(Math.round(seconds / value), unit);
        }
    }
}

/* -------------------------------------------------------------------------- */
/* Signal formatting (en-ID: 1.234.567,89; compact volume: 277,45M)            */
/* -------------------------------------------------------------------------- */

/** Cap so dust prices stay readable instead of printing dozens of digits. */
const MAX_PRICE_DECIMALS = 12;

/** Formatters cached by decimal count (prices repeat the same few magnitudes). */
const priceFormatters = new Map<number, Intl.NumberFormat>();

function getPriceFormatter(decimals: number): Intl.NumberFormat {
    let formatter = priceFormatters.get(decimals);

    if (!formatter) {
        formatter = new Intl.NumberFormat("en-ID", {
            maximumFractionDigits: decimals,
        });
        priceFormatters.set(decimals, formatter);
    }

    return formatter;
}

/**
 * Decimal places needed for a 1% move to be visible, plus one guard digit.
 *
 * 1% of `20` is `0.2` (1 digit), so `20` gets 2 decimals. Trailing zeros are
 * dropped by the formatter, so `20,2` reads naturally while float residue like
 * `0.11230000000000000000002` rounds away to `0,1123`.
 */
export function priceDecimals(value: number): number {
    const magnitude = Math.abs(value);

    if (!Number.isFinite(magnitude) || magnitude === 0) return 2;

    const digits = 3 - Math.floor(Math.log10(magnitude));

    return Math.min(Math.max(digits, 0), MAX_PRICE_DECIMALS);
}

const volumeFormatter = new Intl.NumberFormat("id-ID", {
    notation: "compact",
    style: "currency",
    currency: "IDR",
    // maximumFractionDigits: 2,
    compactDisplay: "short",
});

/**
 * Price rounded to the precision where a 1% difference is visible (with a
 * guard digit), e.g. `20,2` or `0,1123`; large IDR amounts lose the cents.
 */
export function formatPrice(value: number): string {
    if (!Number.isFinite(value)) return String(value);

    return getPriceFormatter(priceDecimals(value)).format(value);
}

/** Compact volume, e.g. `277,45M` (K/M/B). */
export function formatCompact(value: number): string {
    return volumeFormatter.format(value);
}

/** Whole Rupiah amount with Indonesian thousands separators, e.g. `2.000.000`. */
const rupiahAmountFormatter = new Intl.NumberFormat("id-ID", {
    maximumFractionDigits: 0,
});

export function formatRupiahAmount(value: number): string {
    return rupiahAmountFormatter.format(value);
}

/** Whole Rupiah amount with its unit, e.g. `2.000.000 Rupiah`. */
export function formatRupiah(value: number): string {
    return `${formatRupiahAmount(value)} Rupiah`;
}

/** Accept formatted Rupiah text and return the plain integer, e.g. `2.000.000` -> `2000000`. */
export function parseRupiahAmount(
    value: string | undefined,
): number | undefined {
    const digits = (value ?? "").replace(/\D/g, "");

    if (digits === "") return undefined;

    const amount = Number(digits);

    return Number.isSafeInteger(amount) && amount >= 1 ? amount : undefined;
}

/** Stable canonical key for an exchange pair in the settings form, e.g. `1:2`. */
export function exchangePairKey(
    exchangeAId: number,
    exchangeBId: number,
): string {
    return exchangeAId < exchangeBId
        ? `${exchangeAId}:${exchangeBId}`
        : `${exchangeBId}:${exchangeAId}`;
}

/** Ratio (`0.0085`) as a percentage string (`0.85 %`). */
export function formatProfitPercentage(ratio: number): string {
    return `${(ratio * 100).toFixed(2)} %`;
}

/* -------------------------------------------------------------------------- */
/* Inline form validation                                                     */
/* -------------------------------------------------------------------------- */

export type ValidationMessage = { field: string; message: string };

/** A form field as the loose route schemas let it through. */
type FormValue = string | number | boolean | undefined;

const isText = (value: FormValue): value is string => typeof value === "string";

/** The `error` copy a form schema property declares. */
const FieldCopySchema = Type.Object({ error: Type.String() });

export function formParse<T extends TSchema>(
    schema: T,
    body: { [field: string]: FormValue },
):
    | { ok: true; value: Static<T> }
    | { ok: false; messages: ValidationMessage[] } {
    const value = Value.Convert(
        schema,
        Object.fromEntries(
            Object.entries(body).map(([key, value]) => [
                key,
                isText(value) ? value.trim() : value,
            ]),
        ),
    );

    if (Value.Check(schema, value)) return { ok: true, value };

    const errors = Value.Errors(schema, value);
    const properties = IsObject(schema) ? schema.properties : {};

    // A union reports one error per member (plus the `anyOf` summary), so keep
    // the first failure per field: one line of copy per invalid field.
    const seen = new Set<string>();
    const messages: ValidationMessage[] = [];

    for (const error of errors) {
        const field = error.instancePath.replace(/^\//, "");

        if (seen.has(field)) continue;
        seen.add(field);
        const property = properties[field];
        messages.push({
            field,
            message: Value.Check(FieldCopySchema, property)
                ? property.error
                : error.message,
        });
    }

    return { ok: false, messages };
}

export function toBoolean(
    value: string | boolean | undefined,
): boolean | undefined {
    if (value === undefined) return undefined;

    return value === true || value === "true";
}

export const formBoolean = t.Union([
    t.Literal("true"),
    t.Literal("false"),
    t.Boolean(),
]);

/** A repeated query param arrives as a string, an array, or nothing. */
export function toStringArray(value: string | string[] | undefined): string[] {
    if (value === undefined) return [];

    return Array.isArray(value) ? value : [value];
}

export type ApiError = { status: number; value: unknown } | null | undefined;

/** The upstream message of an Eden error, when it carries one. */
/** `{ message }` from lister, or a validation body with a `summary`. */
const ErrorBodySchema = Type.Object({
    message: Type.Optional(Type.String()),
    summary: Type.Optional(Type.String()),
});

export function apiErrorMessage(
    error: Pick<NonNullable<ApiError>, "value"> | null | undefined,
): string | undefined {
    const value = error?.value;

    if (Value.Check(Type.String(), value)) return value || undefined;

    if (!Value.Check(ErrorBodySchema, value)) return undefined;

    return value.message || value.summary || undefined;
}

export function addErrorMessage(
    entity: string,
    error: ApiError,
    action: "add" | "save" = "add",
): ValidationMessage {
    const raw = apiErrorMessage(error) ?? "";

    if (/cmc\s*id/i.test(raw)) {
        return {
            field: "cmcId",
            message:
                "That CMC ID is already in use. Check the ID and try again.",
        };
    }

    if (/\bslug\b/i.test(raw)) {
        return {
            field: "slug",
            message:
                "That slug is already in use. Pick another slug and try again.",
        };
    }

    if (/\bcode\b/i.test(raw)) {
        return {
            field: "code",
            message:
                "That code is already in use. Pick another code and try again.",
        };
    }

    return {
        field: "",
        message: `Could not ${action} the ${entity}. Check the details are unique, then try again.`,
    };
}

export function resolvedQuery<T extends object>(query: T): Required<T> {
    // SAFETY: Elysia applies every pagination default before the handler runs.
    return query as Required<T>;
}
