import { describe, expect, test } from "bun:test";

import { mergeLinks, mergeNetworks } from "./chain-alias";

describe("mergeNetworks", () => {
    test("keeps each label once, in first-seen order", () => {
        expect(mergeNetworks("ARB", "ARBI, ARB")).toBe("ARB, ARBI");
    });

    test("ignores missing and blank labels", () => {
        expect(mergeNetworks(null, " , ", "ARBI")).toBe("ARBI");
        expect(mergeNetworks(null, null)).toBeNull();
    });
});

describe("mergeLinks", () => {
    const closed = {
        withdrawEnabled: false,
        depositEnabled: false,
        network: "ARB",
        contract: null,
    };

    test("a network works if either label does", () => {
        const merged = mergeLinks(closed, {
            withdrawEnabled: true,
            depositEnabled: false,
            network: "ARBI",
            contract: "0x912c",
        });

        expect(merged).toEqual({
            withdrawEnabled: true,
            depositEnabled: false,
            network: "ARB, ARBI",
            contract: "0x912c",
        });
    });

    test("the target keeps its own contract", () => {
        expect(
            mergeLinks(
                { ...closed, contract: "0xaaaa" },
                { ...closed, contract: "0xbbbb" },
            ).contract,
        ).toBe("0xaaaa");
    });
});
