import { type Static, Type as t } from "typebox";
import { Value } from "typebox/value";

/** Redis key holding the current runtime settings. */
export const SettingsKey = "arbitrator-settings" as const;

/** Pub/sub channel the receiver listens on when settings change. */
export const SettingsChannel = "arbitrator.settings.changed" as const;

export const DEFAULT_SETTINGS = {
    minimumSearchVolume: 2_000_000,
} as const;

/** Canonical key for an unordered exchange pair, e.g. `1:2`. */
export function routingPairKey(
    exchangeAId: number,
    exchangeBId: number,
): string {
    return exchangeAId < exchangeBId
        ? `${exchangeAId}:${exchangeBId}`
        : `${exchangeBId}:${exchangeAId}`;
}

export function parseRoutingPairKey(
    key: string,
): { exchangeAId: number; exchangeBId: number } | undefined {
    const match = /^(\d+):(\d+)$/.exec(key);

    if (!match) return undefined;

    const exchangeAId = Number(match[1]);
    const exchangeBId = Number(match[2]);

    if (
        !Number.isSafeInteger(exchangeAId) ||
        !Number.isSafeInteger(exchangeBId) ||
        exchangeAId < 1 ||
        exchangeBId < 1 ||
        exchangeAId === exchangeBId
    ) {
        return undefined;
    }

    return { exchangeAId, exchangeBId };
}

/** Canonical, deduplicated routing pair keys in stable order. */
export function normalizeRoutingPairKeys(keys: readonly string[]): string[] {
    const canonical = new Set<string>();

    for (const key of keys) {
        const pair = parseRoutingPairKey(key);

        if (pair) {
            canonical.add(routingPairKey(pair.exchangeAId, pair.exchangeBId));
        }
    }

    return [...canonical].sort((a, b) => {
        const left = parseRoutingPairKey(a)!;
        const right = parseRoutingPairKey(b)!;

        return (
            left.exchangeAId - right.exchangeAId ||
            left.exchangeBId - right.exchangeBId
        );
    });
}

export const routingPairKeySchema = t.String({
    pattern: "^[1-9][0-9]*:[1-9][0-9]*$",
});

export const settingsSchema = t.Object({
    minimumSearchVolume: t.Integer({
        minimum: 1,
        default: DEFAULT_SETTINGS.minimumSearchVolume,
    }),
    disabledRoutingPairs: t.Array(routingPairKeySchema, { default: [] }),
});

export type Settings = Static<typeof settingsSchema>;

export const settingsUpdateSchema = t.Object({
    minimumSearchVolume: t.Optional(t.Integer({ minimum: 1 })),
    disabledRoutingPairs: t.Optional(t.Array(routingPairKeySchema)),
});

export type SettingsUpdate = Static<typeof settingsUpdateSchema>;

/** Defaults when Redis has never stored a settings document. */
export function defaultSettings(): Settings {
    return {
        minimumSearchVolume: DEFAULT_SETTINGS.minimumSearchVolume,
        disabledRoutingPairs: [],
    };
}

/** Older settings only stored the minimum volume, so allow partial documents. */
const storedSettingsSchema = t.Object({
    minimumSearchVolume: t.Optional(
        t.Integer({
            minimum: 1,
            default: DEFAULT_SETTINGS.minimumSearchVolume,
        }),
    ),
    disabledRoutingPairs: t.Optional(t.Array(t.String())),
});

/** Parse and validate a settings document; `undefined` when malformed. */
export function decodeSettings(raw: string | null): Settings | undefined {
    if (raw === null) return undefined;

    let parsed: unknown;

    try {
        parsed = JSON.parse(raw);
    } catch {
        return undefined;
    }

    if (!Value.Check(storedSettingsSchema, parsed)) return undefined;

    const candidate: Settings = {
        minimumSearchVolume:
            parsed.minimumSearchVolume ?? DEFAULT_SETTINGS.minimumSearchVolume,
        disabledRoutingPairs: normalizeRoutingPairKeys(
            parsed.disabledRoutingPairs ?? [],
        ),
    };

    return Value.Check(settingsSchema, candidate) ? candidate : undefined;
}
