import { formatEdenError, lister } from "@arbitrator/sdk";

/**
 * Every lister call resolves to Eden's `{ data, error }` result. `must` unwraps
 * it and turns a failed call into a thrown error.
 */
export type Outcome<T> = { data: T | null; error: unknown };

export function must<T>(label: string, result: Outcome<T>): T {
    if (result.error) {
        throw new Error(`${label}: ${formatEdenError(result.error)}`);
    }

    if (result.data === null) {
        throw new Error(`${label}: lister returned no data`);
    }

    return result.data;
}

/** Confirm the lister service is reachable before doing any work. */
export async function pingLister(): Promise<void> {
    must("ping lister", await lister.utility.ping.get());
}
