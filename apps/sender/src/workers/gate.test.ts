import { describe, expect, test } from "bun:test";

import { Value } from "typebox/value";

import { GateDepthSchema, gateBook } from "./gate";

describe("Gate books", () => {
    test("prices and amounts are read as numbers", () => {
        const depth = Value.Parse(
            GateDepthSchema,
            JSON.parse(
                `{"current":1,"update":1,"asks":[["48555.5","0.0002"]],"bids":[["48555.4","1.5"]]}`,
            ),
        );

        expect(gateBook(depth)).toEqual({
            asks: [[48555.5, 0.0002]],
            bids: [[48555.4, 1.5]],
        });
    });
});
