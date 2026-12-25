export const LastPricePrefix = "last-price:" as const;

/** Redis key for one symbol's last price, e.g. `last-price:usdt`. */
export const lastPriceKey = (symbol: string) =>
    `${LastPricePrefix}${symbol.toLowerCase()}`;
