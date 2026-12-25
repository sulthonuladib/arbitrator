import { type Static, Type as t } from "typebox";

export const OpportunityQuotesKey = "opportunity-quotes" as const;

export const OpportunityLegsKey = "opportunity-legs" as const;

export const opportunityLegSchema = t.Object({
    cmcId: t.Integer(),
    buyExchangeId: t.Integer(),
    sellExchangeId: t.Integer(),
    buyExchangeSymbol: t.String(),
    sellExchangeSymbol: t.String(),
});

export type OpportunityLeg = Static<typeof opportunityLegSchema>;

export const opportunityLegsSchema = t.Array(opportunityLegSchema);

export type OpportunityQuote = {
    exchangeId: number;
    cmcId: number;
    buyPrice: number;
    buyVolume: number;
    sellPrice: number;
    sellVolume: number;
};

export const quoteField = (exchangeId: number, cmcId: number) =>
    `${exchangeId}:${cmcId}`;

export function encodeQuote(quote: OpportunityQuote): string {
    return `${quote.buyPrice},${quote.buyVolume},${quote.sellPrice},${quote.sellVolume}`;
}

export function decodeQuote(
    field: string,
    value: string,
): OpportunityQuote | undefined {
    const keyParts = field.split(":");
    const valueParts = value.split(",");

    if (keyParts.length !== 2 || valueParts.length !== 4) return undefined;

    if ([...keyParts, ...valueParts].some((part) => part.trim() === ""))
        return undefined;

    const [exchangeId, cmcId] = keyParts.map(Number);
    const values = valueParts.map(Number);

    if (!Number.isInteger(exchangeId) || !Number.isInteger(cmcId))
        return undefined;

    if (!values.every(Number.isFinite)) return undefined;

    const [buyPrice, buyVolume, sellPrice, sellVolume] = values;

    return {
        exchangeId: exchangeId!,
        cmcId: cmcId!,
        buyPrice: buyPrice!,
        buyVolume: buyVolume!,
        sellPrice: sellPrice!,
        sellVolume: sellVolume!,
    };
}
