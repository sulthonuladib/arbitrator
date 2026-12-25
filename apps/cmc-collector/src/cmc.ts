const COIN_LOGO_BASE = "https://s2.coinmarketcap.com/static/img/coins/64x64";

const EXCHANGE_LOGO_BASE =
    "https://s2.coinmarketcap.com/static/img/exchanges/64x64";

export function coinLogoUrl(cmcId: number): string {
    return `${COIN_LOGO_BASE}/${cmcId}.png`;
}

export function exchangeLogoUrl(cmcId: number): string {
    return `${EXCHANGE_LOGO_BASE}/${cmcId}.png`;
}

/** Best-effort, log-friendly rendering of an error value. */
export function formatError(cause: unknown): string {
    if (cause instanceof Error) {
        return cause.message;
    }

    try {
        return JSON.stringify(cause);
    } catch {
        return String(cause);
    }
}
