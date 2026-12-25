import type { OpportunitySignal } from "@arbitrator/lister/types";

type BaseCurrency = OpportunitySignal["buyExchange"]["baseCurrency"];

export function signalColorClass(
    buy: BaseCurrency,
    sell: BaseCurrency,
): string {
    return `signal-${buy}-${sell}`;
}
