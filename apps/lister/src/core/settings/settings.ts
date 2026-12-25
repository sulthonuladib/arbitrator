import {
    defaultSettings,
    normalizeRoutingPairKeys,
    SettingsChannel,
    SettingsKey,
    type Settings,
    type SettingsUpdate,
} from "@arbitrator/contracts";
import { redis } from "bun";
import { eq } from "drizzle-orm";

import { database } from "../../database/connection";
import { appSettings } from "./settings.sql";

const SETTINGS_ID = 1;

function encodeSettings(settings: Settings): string {
    return JSON.stringify({
        minimumSearchVolume: settings.minimumSearchVolume,
        disabledRoutingPairs: normalizeRoutingPairKeys(
            settings.disabledRoutingPairs,
        ),
    });
}

export namespace SettingsStore {
    export async function get(): Promise<Settings> {
        const row = await database
            .select()
            .from(appSettings)
            .where(eq(appSettings.id, SETTINGS_ID))
            .limit(1)
            .then((rows) => rows.at(0));

        if (!row) return defaultSettings();

        return {
            minimumSearchVolume: row.minimumSearchVolume,
            disabledRoutingPairs: normalizeRoutingPairKeys(
                row.disabledRoutingPairs,
            ),
        };
    }

    export async function update(input: SettingsUpdate): Promise<Settings> {
        const current = await get();

        const settings: Settings = {
            minimumSearchVolume:
                input.minimumSearchVolume ?? current.minimumSearchVolume,
            disabledRoutingPairs:
                input.disabledRoutingPairs === undefined
                    ? current.disabledRoutingPairs
                    : normalizeRoutingPairKeys(input.disabledRoutingPairs),
        };

        await database
            .insert(appSettings)
            .values({
                id: SETTINGS_ID,
                minimumSearchVolume: settings.minimumSearchVolume,
                disabledRoutingPairs: settings.disabledRoutingPairs,
            })
            .onConflictDoUpdate({
                target: appSettings.id,
                set: {
                    minimumSearchVolume: settings.minimumSearchVolume,
                    disabledRoutingPairs: settings.disabledRoutingPairs,
                    updatedAt: new Date(),
                },
            });

        await publishSettings(settings);

        return settings;
    }

    /** Mirror the persisted row into Redis so the receiver can read it at boot. */
    export async function syncCache(): Promise<Settings> {
        const settings = await get();

        await redis.set(SettingsKey, encodeSettings(settings));

        return settings;
    }
}

async function publishSettings(settings: Settings): Promise<void> {
    const encoded = encodeSettings(settings);

    await redis.set(SettingsKey, encoded);
    await redis.publish(SettingsChannel, encoded);
}
