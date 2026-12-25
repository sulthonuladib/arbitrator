import { describe, expect, it } from "bun:test";

import { decodeSettings, DEFAULT_SETTINGS, defaultSettings } from "./settings";

describe("settings", () => {
    it("defaults the minimum search volume to 2,000,000", () => {
        expect(defaultSettings()).toEqual({
            minimumSearchVolume: 2_000_000,
            disabledRoutingPairs: [],
        });
        expect(DEFAULT_SETTINGS.minimumSearchVolume).toBe(2_000_000);
    });

    it("decodes a valid settings document", () => {
        expect(
            decodeSettings(
                JSON.stringify({
                    minimumSearchVolume: 10_000_000,
                    disabledRoutingPairs: ["4:2", "2:1", "2:4"],
                }),
            ),
        ).toEqual({
            minimumSearchVolume: 10_000_000,
            disabledRoutingPairs: ["1:2", "2:4"],
        });
    });

    it("backfills disabled routing pairs on older documents", () => {
        expect(
            decodeSettings(JSON.stringify({ minimumSearchVolume: 5_000_000 })),
        ).toEqual({
            minimumSearchVolume: 5_000_000,
            disabledRoutingPairs: [],
        });
    });

    it("rejects malformed or invalid documents", () => {
        expect(decodeSettings(null)).toBeUndefined();
        expect(decodeSettings("not json")).toBeUndefined();
        expect(
            decodeSettings(JSON.stringify({ minimumSearchVolume: 0 })),
        ).toBeUndefined();
        expect(
            decodeSettings(JSON.stringify({ minimumSearchVolume: "2" })),
        ).toBeUndefined();
    });
});
