import {
    type MetadataChangedInput,
    RoutingKeys,
    metadataChangedSchema,
} from "@arbitrator/contracts";
import { Value } from "typebox/value";

import { publish } from "./publisher";

export async function publishMetadataChanged(
    input: MetadataChangedInput,
): Promise<boolean> {
    const candidate = {
        version: 1 as const,
        occurredAt: new Date().toISOString(),
        ...input,
    };

    if (!Value.Check(metadataChangedSchema, candidate)) {
        return false;
    }

    return publish(RoutingKeys.metadataChanged, candidate, {
        persistent: true,
    });
}
