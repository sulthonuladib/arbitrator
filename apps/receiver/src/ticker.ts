import type { TickerBatchEvent } from "@arbitrator/contracts";

/**
 * Turn one ticker batch into per-token IDR prices, the unit `price_gap`
 * compares in. Pure: the caller supplies the venue's quote currency, the
 * USDT/IDR rate and the batched-ticker multipliers.
 *
 * - IDR venues already quote IDR; only a batched ticker (`1000SATS`) is
 *   divided down to one token.
 * - USDT venues are divided by the multiplier and converted with the rate.
 */
export function normalizeTickerBatch(
    batch: TickerBatchEvent,
    options: {
        idrQuoted: boolean;
        idrRate: number;
        multiplierFor: (cmcId: number) => number;
    },
): Array<{ cmcId: number; price: number }> {
    const rate = options.idrQuoted ? 1 : options.idrRate;
    const out: Array<{ cmcId: number; price: number }> = [];
    for (const { cmcId, price } of batch.prices) {
        if (!Number.isFinite(price) || price <= 0) continue;
        const multiplier = options.multiplierFor(cmcId);
        out.push({ cmcId, price: (price / multiplier) * rate });
    }
    return out;
}
