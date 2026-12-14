import { type Static, Type as t } from "typebox";

/**
 * Opportunities live in Redis, not Postgres: the transfer legs (written by
 * lister's `opportunity.sync`) and the live per-venue quotes (written by the
 * receiver). Lister joins the two when it serves the signal board. Never write
 * a key literal in a service; import from here.
 */

/**
 * Live per-venue quotes. One hash holds every quote: field
 * `<exchangeId>:<cmcId>`, value the encoded quote. A field is written by
 * exactly one receiver process (the one that owns the exchange's queue), with
 * a plain `HSET`: no row, no lock, no ordering between venues. Each field
 * expires `QUOTE_TTL_SECONDS` after its last write (`HEXPIRE`), so a market
 * that stops streaming drops out on its own.
 */
export const OpportunityQuotesKey = "opportunity-quotes" as const;

/**
 * Every directed transfer leg, as one JSON array (`opportunityLegsSchema`),
 * replaced as a whole by each `opportunity.sync`. It only changes when an
 * exchange starts/stops or metadata changes, so a whole-value `SET` is simpler
 * than per-leg writes and readers never see a half-updated set.
 */
export const OpportunityLegsKey = "opportunity-legs" as const;

/**
 * A directed leg: acquire the coin on `buyExchangeId`, move it, and dispose of
 * it on `sellExchangeId`. One direction does not imply the other. The
 * per-exchange tickers label each side on the signal board.
 */
export const opportunityLegSchema = t.Object({
    cmcId: t.Integer(),
    buyExchangeId: t.Integer(),
    sellExchangeId: t.Integer(),
    buyExchangeSymbol: t.String(),
    sellExchangeSymbol: t.String(),
});

export type OpportunityLeg = Static<typeof opportunityLegSchema>;

export const opportunityLegsSchema = t.Array(opportunityLegSchema);

/** A quote not refreshed for this long is gone (per-field `HEXPIRE`). */
export const QUOTE_TTL_SECONDS = 60;

/**
 * One venue's quote for one coin, as both sides of a leg read it.
 *
 * `buyPrice`/`buyVolume` is what buying on this venue costs: the ask at the
 * volume target. `sellPrice`/`sellVolume` is what selling there yields: the
 * bid. A leg reads the first pair from its buy venue and the second from its
 * sell venue. `at` is the write time (epoch ms).
 */
export type OpportunityQuote = {
    exchangeId: number;
    cmcId: number;
    buyPrice: number;
    buyVolume: number;
    sellPrice: number;
    sellVolume: number;
    at: number;
};

/** Hash field of one venue's quote for one coin. */
export const quoteField = (exchangeId: number, cmcId: number) =>
    `${exchangeId}:${cmcId}`;

/**
 * Encode a quote's values as `buyPrice,buyVolume,sellPrice,sellVolume,at`.
 * Plain numbers, so a read is a `split`, not a JSON parse and schema check.
 */
export function encodeQuote(quote: OpportunityQuote): string {
    return `${quote.buyPrice},${quote.buyVolume},${quote.sellPrice},${quote.sellVolume},${quote.at}`;
}

/**
 * Decode one hash entry. `undefined` for a malformed field or value: Redis is
 * a boundary, so nothing read from it is trusted.
 */
export function decodeQuote(
    field: string,
    value: string,
): OpportunityQuote | undefined {
    const keyParts = field.split(":");
    const valueParts = value.split(",");

    // `Number("")` is 0: an empty part must not read as a price of zero.
    if (keyParts.length !== 2 || valueParts.length !== 5) return undefined;

    if ([...keyParts, ...valueParts].some((part) => part.trim() === ""))
        return undefined;

    const [exchangeId, cmcId] = keyParts.map(Number);
    const values = valueParts.map(Number);

    if (!Number.isInteger(exchangeId) || !Number.isInteger(cmcId))
        return undefined;

    if (!values.every(Number.isFinite)) return undefined;

    const [buyPrice, buyVolume, sellPrice, sellVolume, at] = values;

    return {
        exchangeId: exchangeId!,
        cmcId: cmcId!,
        buyPrice: buyPrice!,
        buyVolume: buyVolume!,
        sellPrice: sellPrice!,
        sellVolume: sellVolume!,
        at: at!,
    };
}
