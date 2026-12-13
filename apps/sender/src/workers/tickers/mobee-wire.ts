import { decodeFields, MOBEE_QUOTE } from "../mobee";

/**
 * Mobee last-price wire format, on top of the protobuf codec in
 * `workers/mobee.ts`. Pure helpers for `tickers/mobee.ts`.
 *
 * Topic `mini_ticker` (no pair) pushes a FULL snapshot of every pair (~439,
 * IDR and USDT quotes) about every 3 s, so no REST seed is needed. Event
 * payload = repeated field 1, each entry `{ 1 base, 2 quote, 3 last, 4 chg%,
 * 5 open, 6 quoteVol, 7 baseVol, 8 low, 9 high }`, all strings.
 */
export const MINI_TICKER_TOPIC = "mini_ticker";

const decoder = new TextDecoder();

const text = (value: number | Uint8Array | undefined): string | undefined =>
    value instanceof Uint8Array ? decoder.decode(value) : undefined;

/** `mini_ticker` payload -> base ticker (upper case) -> last, IDR pairs only. */
export function decodeMiniTickers(payload: Uint8Array): Map<string, number> {
    const out = new Map<string, number>();
    let entries;
    try {
        entries = decodeFields(payload);
    } catch {
        return out;
    }
    for (const entry of entries) {
        if (entry.no !== 1 || !(entry.value instanceof Uint8Array)) continue;
        let fields;
        try {
            fields = decodeFields(entry.value);
        } catch {
            continue;
        }
        const get = (no: number) =>
            text(fields.find((field) => field.no === no)?.value);
        if (get(2) !== MOBEE_QUOTE) continue;
        const base = get(1);
        const price = Number(get(3));
        if (base && Number.isFinite(price) && price > 0) {
            out.set(base.toUpperCase(), price);
        }
    }
    return out;
}
