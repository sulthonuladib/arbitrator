import { describe, expect, it } from "bun:test";

import {
    decodeQuote,
    encodeQuote,
    type OpportunityQuote,
    quoteField,
} from "./quote";

const quote: OpportunityQuote = {
    exchangeId: 7,
    cmcId: 1027,
    buyPrice: 51_234_567.25,
    buyVolume: 2_000_123.5,
    sellPrice: 51_200_000,
    sellVolume: 2_100_000.75,
    at: 1_797_200_000_000,
};

describe("quote encoding", () => {
    it("round-trips a quote through its field and value", () => {
        const field = quoteField(quote.exchangeId, quote.cmcId);

        expect(field).toBe("7:1027");
        expect(decodeQuote(field, encodeQuote(quote))).toEqual(quote);
    });

    it("keeps a side that was not found as zero", () => {
        const empty = { ...quote, sellPrice: 0, sellVolume: 0 };

        expect(decodeQuote("7:1027", encodeQuote(empty))).toEqual(empty);
    });

    it("rejects malformed fields and values", () => {
        const value = encodeQuote(quote);

        expect(decodeQuote("7", value)).toBeUndefined();
        expect(decodeQuote("7:1027:1", value)).toBeUndefined();
        expect(decodeQuote("x:1027", value)).toBeUndefined();
        expect(decodeQuote("7:1027", "1,2,3,4")).toBeUndefined();
        expect(decodeQuote("7:1027", "1,2,3,4,5,6")).toBeUndefined();
        expect(decodeQuote("7:1027", "1,2,NaN,4,5")).toBeUndefined();
        expect(decodeQuote("7:1027", "1,2,,4,5")).toBeUndefined();
        expect(decodeQuote(":1027", value)).toBeUndefined();
    });
});
