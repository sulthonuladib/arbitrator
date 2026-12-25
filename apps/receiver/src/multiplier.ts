/** Ticker prefixes that mean "this price is for N tokens". */
const TICKER_MULTIPLIERS: ReadonlyArray<
    readonly [prefix: string, units: number]
> = [
    ["1M", 1_000_000],
    ["1000", 1000],
];

export function multiplierFor(
    exchangeSymbol: string,
    coinSymbol: string,
): number {
    const ticker = exchangeSymbol.trim().toUpperCase();
    const symbol = coinSymbol.trim().toUpperCase();

    if (symbol.length === 0 || ticker === symbol) return 1;

    for (const [prefix, units] of TICKER_MULTIPLIERS) {
        if (!ticker.startsWith(prefix)) continue;

        if (ticker.slice(prefix.length) === symbol) return units;
    }

    return 1;
}
