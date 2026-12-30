/**
 * Signal numbers as text. The browser draws the signal cards, so this module
 * stays free of server imports.
 */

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

/**
 * Price rounded to the precision where a 1% difference is visible (with a
 * guard digit), e.g. `20,2` or `0,1123`; large IDR amounts lose the cents.
 */
export function formatPrice(value: number): string {
    if (!Number.isFinite(value)) return String(value);

    return getPriceFormatter(priceDecimals(value)).format(value);
}

/** A price without the digits `formatPrice` never shows. */
export function roundPrice(value: number): number {
    return Number(value.toFixed(priceDecimals(value)));
}

const COMPACT = { notation: "compact", compactDisplay: "short" } as const;

const rupiahFormatter = new Intl.NumberFormat("id-ID", {
    ...COMPACT,
    style: "currency",
    currency: "IDR",
});

const amountFormatter = new Intl.NumberFormat("id-ID", COMPACT);

/** Compact Rupiah volume with its unit, e.g. `Rp 2,9 jt`. */
export function formatCompact(value: number): string {
    return rupiahFormatter.format(value);
}

/** The same without the unit, where space is tight, e.g. `2,9 jt`. */
export function formatAmount(value: number): string {
    return amountFormatter.format(value);
}

/** Ratio (`0.0085`) as a percentage string (`0.85 %`). */
export function formatProfitPercentage(ratio: number): string {
    return `${(ratio * 100).toFixed(2)} %`;
}

/** A ratio without the digits `formatProfitPercentage` never shows. */
export function roundRatio(ratio: number): number {
    return Number(ratio.toFixed(4));
}

const MINUTE = 60;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** Seconds in the steps that `formatAge` shows, so it only changes with them. */
export function roundAge(seconds: number): number {
    const step = seconds < HOUR ? MINUTE : seconds < DAY ? HOUR : DAY;

    return Math.max(0, Math.floor(seconds / step) * step);
}

/** How long something has lasted, e.g. `5 min`, `3 h` or `2 d`. */
export function formatAge(seconds: number): string {
    if (seconds < MINUTE) return "< 1 min";

    if (seconds < HOUR) return `${Math.floor(seconds / MINUTE)} min`;

    return seconds < DAY
        ? `${Math.floor(seconds / HOUR)} h`
        : `${Math.floor(seconds / DAY)} d`;
}

export type ShortPrice = {
    text: string;
    /** Zeros between `0,0` and `rest`, for prices like `0,000000222`. */
    zeros?: number;
    rest?: string;
};

/** Longest price that fits beside another one on a compact card. */
const MAX_PRICE_LENGTH = 11;

const TINY_PRICE = /^0,(0{4,})(\d{1,4})/;

const millionsFormatter = new Intl.NumberFormat("id-ID", {
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
});

/** `formatPrice`, with the leading zeros counted and billions in millions. */
export function shortPrice(value: number): ShortPrice {
    const text = formatPrice(value);
    const [tiny, zeros = "", rest = ""] = TINY_PRICE.exec(text) ?? [];

    if (tiny) return { text: "0,0", zeros: zeros.length, rest };

    return text.length > MAX_PRICE_LENGTH && value >= 1e6
        ? { text: `${millionsFormatter.format(value / 1e6)} jt` }
        : { text };
}
