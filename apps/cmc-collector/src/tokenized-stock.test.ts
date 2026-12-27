import { describe, expect, test } from "bun:test";

import { isTokenizedStock } from "./tokenized-stock";

describe("isTokenizedStock", () => {
    test("matches xStock, bStock and Ondo issuer markers", () => {
        expect(
            isTokenizedStock(
                "NVIDIA tokenized stock (xStock)",
                "nvidia-tokenized-stock-xstock",
            ),
        ).toBe(true);
        expect(
            isTokenizedStock(
                "Strategy Tokenized bStocks",
                "strategy-tokenized-bstocks",
            ),
        ).toBe(true);
        expect(isTokenizedStock("Tesla (Ondo)", "tesla-ondo")).toBe(true);
        expect(
            isTokenizedStock(
                "NVIDIA Tokenized Stock (Ondo)",
                "nvidia-tokenized-stock-ondo",
            ),
        ).toBe(true);
        expect(
            isTokenizedStock(
                "Apple Tokenized Stock (Reality)",
                "apple-tokenized-stock-reality",
            ),
        ).toBe(true);
        expect(
            isTokenizedStock(
                "OpenAI Pre-IPO stock (Republic)",
                "openai-pre-ipo-stock-republic",
            ),
        ).toBe(true);
        expect(
            isTokenizedStock(
                "Apple Inc (Derivatives)",
                "apple-inc-derivatives",
            ),
        ).toBe(true);
    });

    test("matches the venue's short name for xStock/bStock", () => {
        expect(isTokenizedStock("Coinbase xStock")).toBe(true);
        expect(isTokenizedStock("Accenture Ondo Tokenized")).toBe(true);
        expect(isTokenizedStock("Meta xStock")).toBe(true);
    });

    test("keeps regular Ondo and other coins", () => {
        expect(isTokenizedStock("Ondo", "ondo-finance")).toBe(false);
        expect(
            isTokenizedStock("Ondo US Dollar Yield", "ondo-us-dollar-yield"),
        ).toBe(false);
        expect(isTokenizedStock("Bitcoin", "bitcoin")).toBe(false);
        expect(
            isTokenizedStock(
                "Tokenlon Network Token",
                "tokenlon-network-token",
            ),
        ).toBe(false);
        expect(isTokenizedStock("Apple Inc.", "apple-inc")).toBe(false);
    });
});
