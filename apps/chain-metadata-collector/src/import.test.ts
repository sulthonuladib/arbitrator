import { describe, expect, test } from "bun:test";

import { indexChainsByCode } from "./import";

describe("indexChainsByCode", () => {
    test("finds a chain added by hand under its canonical code", () => {
        const byCode = indexChainsByCode([
            { id: 2, code: "BEP20" },
            { id: 4, code: "ERC20" },
        ]);

        expect(byCode.get("BSC")).toBe(2);
        expect(byCode.get("ETH")).toBe(4);
        expect(byCode.get("BEP20")).toBe(2);
    });

    test("an exact code wins over another spelling of it", () => {
        const byCode = indexChainsByCode([
            { id: 2, code: "BEP20" },
            { id: 34, code: "BSC" },
        ]);

        expect(byCode.get("BSC")).toBe(34);
    });
});
