import {
    decodeStartedExchanges,
    StartedExchangesKey,
} from "@arbitrator/contracts";
import { redis } from "bun";

/** Where the started exchanges are kept, so a restart can resume them. */
export type StartedStore = {
    load(): Promise<string[]>;
    save(slugs: string[]): Promise<void>;
};

export const redisStartedStore: StartedStore = {
    async load() {
        return decodeStartedExchanges(await redis.get(StartedExchangesKey));
    },
    async save(slugs) {
        await redis.set(StartedExchangesKey, JSON.stringify(slugs));
    },
};
