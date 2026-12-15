import { describe, expect, test } from "bun:test";

import { reviewStatusFor } from "./import";

describe("reviewStatusFor", () => {
    test("a name only one exchange uses waits for review", () => {
        // Bitget's `Morph`, Bybit's `ARBI`: maybe a known chain renamed.
        expect(
            reviewStatusFor({ resolved: false, exchangeIds: new Set([4]) }),
        ).toBe("pending");
    });

    test("a name several exchanges agree on is known", () => {
        // Binance, Bitget, Bybit, Gate, KuCoin and LBank all say `ICP`.
        expect(
            reviewStatusFor({
                resolved: false,
                exchangeIds: new Set([2, 3, 4, 5, 7, 9]),
            }),
        ).toBe("known");
        expect(
            reviewStatusFor({ resolved: false, exchangeIds: new Set([2, 3]) }),
        ).toBe("known");
    });

    test("a rule or saved name makes it known on any exchange count", () => {
        expect(
            reviewStatusFor({ resolved: true, exchangeIds: new Set([5]) }),
        ).toBe("known");
    });

    test("a single exchange's label that is the coin's own symbol is known", () => {
        // Gate calls Vaulta's chain `A` and lists the coin `A` on it; LBank
        // `ACCES`. The label is the coin's native network, not an unknown
        // spelling waiting for a human.
        expect(
            reviewStatusFor({
                resolved: false,
                exchangeIds: new Set([8]),
                nativeCoin: true,
            }),
        ).toBe("known");

        expect(
            reviewStatusFor({
                resolved: false,
                exchangeIds: new Set([15]),
                nativeCoin: true,
            }),
        ).toBe("known");
    });

    test("a single exchange name that is no coin's symbol still waits", () => {
        expect(
            reviewStatusFor({
                resolved: false,
                exchangeIds: new Set([8]),
                nativeCoin: false,
            }),
        ).toBe("pending");
    });
});
