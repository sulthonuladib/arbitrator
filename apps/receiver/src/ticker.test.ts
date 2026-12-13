import { describe, expect, test } from "bun:test";

import { normalizeTickerBatch } from "./ticker";

const batch = {
    exchange: "x",
    ts: 1,
    prices: [
        { cmcId: 1, price: 2 },
        { cmcId: 2, price: 3000 },
        { cmcId: 3, price: 0 },
        { cmcId: 4, price: Number.NaN },
    ],
};
const multiplierFor = (cmcId: number) => (cmcId === 2 ? 1000 : 1);

describe("normalizeTickerBatch", () => {
    test("converts a USDT venue with the rate and divides batched tickers", () => {
        expect(
            normalizeTickerBatch(batch, {
                idrQuoted: false,
                idrRate: 16000,
                multiplierFor,
            }),
        ).toEqual([
            { cmcId: 1, price: 32000 },
            { cmcId: 2, price: 48000 },
        ]);
    });

    test("leaves IDR prices in IDR, still per token", () => {
        expect(
            normalizeTickerBatch(batch, {
                idrQuoted: true,
                idrRate: 16000,
                multiplierFor,
            }),
        ).toEqual([
            { cmcId: 1, price: 2 },
            { cmcId: 2, price: 3 },
        ]);
    });
});
