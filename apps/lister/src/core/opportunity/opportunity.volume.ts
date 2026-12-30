import type { OpportunityLeg, VolumeSignals } from "@arbitrator/contracts";

import type { OpportunityRouteKey } from "./opportunity.constants";
import type {
    OpportunitySignal,
    OpportunityVolumeInput,
    OpportunityVolumeOutput,
    OpportunityVolumeSignal,
} from "./opportunity.schema";

/** A route with everything a signal shows but its numbers. */
export type SignalLeg = Omit<
    OpportunitySignal,
    | "buyPrice"
    | "sellPrice"
    | "buyVolume"
    | "sellVolume"
    | "profitPercentage"
    | "profitVolume"
>;

export const MIN_PROFIT_PERCENTAGE = 0.001;

export function legKey(
    leg: Pick<OpportunityLeg, "cmcId" | "buyExchangeId" | "sellExchangeId">,
): string {
    return `${leg.cmcId}:${leg.buyExchangeId}:${leg.sellExchangeId}`;
}

/** The routes asked for; empty means all of them. */
export function routeSet(
    route: OpportunityRouteKey | OpportunityRouteKey[] | undefined,
): Set<OpportunityRouteKey> {
    if (route === undefined) return new Set();

    return new Set(Array.isArray(route) ? route : [route]);
}

type Trade = {
    size: number;
    profit: number;
    buyPrice: number;
    sellPrice: number;
};

/** What a signal's trade comes to at this volume; `undefined` if too big. */
function tradeAt(
    signal: VolumeSignals["signals"][number],
    sizes: number[],
    volume: string,
): Trade | undefined {
    if (volume === "best") {
        const { bestSize, bestProfit, buyPrice, sellPrice } = signal;

        return { size: bestSize, profit: bestProfit, buyPrice, sellPrice };
    }

    const size = Number(volume);
    const trade = signal.trades[sizes.indexOf(size)];

    return trade ? { size, ...trade } : undefined;
}

/** The engine's results at one volume, with names, filtered and ranked. */
export function listAtVolume(
    input: OpportunityVolumeInput,
    results: VolumeSignals | undefined,
    legs: ReadonlyMap<string, SignalLeg>,
): OpportunityVolumeOutput {
    if (!results) return { computedAt: null, sizes: [], signals: [] };

    const routes = routeSet(input.route);
    const minimumProfit = input.minimumProfit ?? 0;
    const signals: OpportunityVolumeSignal[] = [];

    for (const signal of results.signals) {
        // Without one the exchange was just stopped, or the route turned off.
        const leg = legs.get(legKey(signal));

        if (!leg || (routes.size > 0 && !routes.has(leg.route))) continue;
        const trade = tradeAt(signal, results.sizes, input.volume);

        if (!trade || !(trade.size > 0) || trade.profit < minimumProfit) {
            continue;
        }

        const profitPercentage = trade.profit / trade.size;

        if (!(profitPercentage >= MIN_PROFIT_PERCENTAGE)) continue;

        signals.push({
            ...leg,
            buyPrice: trade.buyPrice,
            sellPrice: trade.sellPrice,
            buyVolume: trade.size,
            sellVolume: trade.size + trade.profit,
            profitPercentage,
            profitVolume: trade.profit,
            profits: signal.trades.map((each) => each?.profit ?? null),
            openedAt: signal.openedAt,
        });
    }

    const key = input.orderBy;
    signals.sort((a, b) => b[key] - a[key]);

    return {
        computedAt: results.computedAt,
        sizes: results.sizes,
        signals: signals.slice(0, input.limit ?? 60),
    };
}
