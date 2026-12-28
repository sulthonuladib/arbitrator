import { describe, expect, test } from "bun:test";

import { roundPrice, roundRatio, shortPrice } from "../../utils/format";
import type { CardSignal } from "../pages/signal-frames";
import { type CardView, metricTexts, SignalCard } from "./SignalCard";

const signal: CardSignal = {
    cmcId: 37263,
    buyExchangeId: 1,
    sellExchangeId: 2,
    buyExchangeSymbol: "CC",
    sellExchangeSymbol: "CC",
    buyExchange: {
        id: 1,
        name: "HTX",
        slug: "htx",
        logo: "/htx.png",
        baseCurrency: "usdt",
    },
    sellExchange: {
        id: 2,
        name: "Mobee",
        slug: "mobee",
        logo: "/mobee.png",
        baseCurrency: "idr",
    },
    coin: { id: 7, cmcId: 37263, name: "Canton", symbol: "CC" },
    buyPrice: 1532,
    sellPrice: 1672,
    buyVolume: 2_900_000,
    sellVolume: 11_000_000,
    profitPercentage: 0.0915,
    profitVolume: 267_000,
};

const render = (view: CardView, values: Partial<CardSignal> = {}) =>
    String(SignalCard({ signal: { ...signal, ...values }, view }));

/** Intl puts a no-break space between an amount and its unit. */
const plain = (text: string) => text.replaceAll("\u00a0", " ");

describe("shortPrice", () => {
    test("keeps ordinary prices whole", () => {
        expect(shortPrice(19.58)).toEqual({ text: "19,58" });
        expect(shortPrice(919_700_034)).toEqual({ text: "919.700.034" });
    });

    test("counts the zeros of dust prices", () => {
        expect(shortPrice(0.0000002224)).toEqual({
            text: "0,0",
            zeros: 6,
            rest: "2224",
        });
        // Three zeros are still easy to read.
        expect(shortPrice(0.0002224)).toEqual({ text: "0,0002224" });
    });

    test("shows billions in millions", () => {
        expect(shortPrice(1_234_567_890)).toEqual({ text: "1.234,6 jt" });
    });
});

/** The server only sends the digits that these leave. */
test("rounded numbers read the same on a card", () => {
    for (const price of [
        1_632_919_700.034, 919_700_034.5, 1531.992, 19.5849, 9.99996, 6.6528,
        0.11230000000000002, 0.0002224, 0.00000022243,
    ]) {
        for (const view of ["comfortable", "compact"] as const) {
            const exact = { ...signal, buyPrice: price };
            const rounded = { ...signal, buyPrice: roundPrice(price) };

            expect(metricTexts(rounded, view)).toEqual(
                metricTexts(exact, view),
            );
        }
    }

    expect(roundRatio(0.061881785283474086)).toBe(0.0619);
});

describe("SignalCard", () => {
    test("both sizes hold every number, so either can be updated", () => {
        for (const view of ["comfortable", "compact"] as const) {
            const html = plain(render(view));

            for (const [name, { html: text }] of Object.entries(
                metricTexts(signal, view),
            )) {
                expect(html).toContain(`data-signal-metric="${name}"`);
                expect(html).toContain(`>${plain(text)}</span>`);
            }
        }
    });

    test("the compact card drops the units its captions already give", () => {
        expect(plain(render("comfortable"))).toContain("Rp 267 rb");
        expect(plain(render("compact"))).not.toContain("Rp ");
        expect(render("compact")).toContain(">9.15%<");
        expect(render("compact")).toContain('title="Buy price 1.532"');
    });

    test("shows both names when the exchanges disagree", () => {
        const renamed = { buyExchangeSymbol: "AAA", sellExchangeSymbol: "BTC" };

        for (const view of ["comfortable", "compact"] as const) {
            const html = render(view, renamed);

            expect(html).toContain('data-clipboard-text="AAA"');
            expect(html).toContain('data-clipboard-text="BTC"');
        }
    });

    test("escapes names that come from an exchange", () => {
        const html = render("compact", {
            buyExchangeSymbol: "<img src=x>",
            sellExchangeSymbol: "<img src=x>",
        });

        expect(html).not.toContain("><IMG");
        expect(html).toContain("&lt;IMG SRC=X&gt;");
    });
});
