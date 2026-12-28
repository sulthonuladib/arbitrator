import type { Static, TSchema } from "typebox";
import { Value } from "typebox/value";

import {
    type CardSignal,
    type Catalog,
    CatalogSchema,
    ExchangesSchema,
    type Signal,
    type SignalCoin,
    type SignalExchange,
} from "../../src/views/pages/signal-frames";

/**
 * The exchanges and coins that signals name by ID, kept for as long as the page
 * is open. A coin or exchange edited meanwhile shows its new name on reload.
 */
const exchanges = new Map<number, SignalExchange>();
const coins = new Map<number, SignalCoin>();

/** How long to wait before asking again for an exchange nobody knows. */
const RETRY_DELAY = 10_000;

let askedAt = -RETRY_DELAY;

export function parseJson<T extends TSchema>(
    schema: T,
    raw: string,
): Static<T> | null {
    try {
        const value: unknown = JSON.parse(raw);

        return Value.Check(schema, value) ? value : null;
    } catch {
        return null;
    }
}

export function learn(catalog: Partial<Catalog>) {
    for (const exchange of catalog.exchanges ?? [])
        exchanges.set(exchange.id, exchange);

    for (const coin of catalog.coins ?? []) coins.set(coin.cmcId, coin);
}

/** Learn what the server put in the page. */
export function readCatalog() {
    const catalog = parseJson(
        CatalogSchema,
        document.querySelector("[data-signal-catalog]")?.textContent ?? "",
    );

    if (catalog) learn(catalog);
}

/** A signal ready to draw; null when it names an exchange added since. */
export function toCard(signal: Signal): CardSignal | null {
    const buyExchange = exchanges.get(signal.buyExchangeId);
    const sellExchange = exchanges.get(signal.sellExchangeId);
    const coin = coins.get(signal.cmcId);

    if (!buyExchange || !sellExchange || !coin) return null;

    return { ...signal, buyExchange, sellExchange, coin };
}

/** Load the exchanges again; false when that taught nothing new. */
export async function reloadExchanges(): Promise<boolean> {
    if (performance.now() - askedAt < RETRY_DELAY) return false;
    askedAt = performance.now();

    try {
        const response = await fetch("/signals/exchanges");
        const list = parseJson(ExchangesSchema, await response.text());
        const isNew = list?.some(({ id }) => !exchanges.has(id)) ?? false;

        if (list) learn({ exchanges: list });

        return isNew;
    } catch {
        return false;
    }
}
