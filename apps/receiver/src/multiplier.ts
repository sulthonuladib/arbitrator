/**
 * Per-ticker multipliers.
 *
 * A few venues quote a coin in batches instead of one unit at a time: Binance
 * lists `1000SATS`, `1000CHEEMS`, `1000CAT` and `1MBABYDOGE`, and Pluang
 * carries the same `1000…` / `1M…` tickers. Every other venue quotes the coin
 * one unit at a time, so the price on such a ticker is 1000 (or 1,000,000)
 * times the per-token price and two venues look like a 988,000 % arbitrage.
 * The receiver divides the price by the multiplier before comparing them.
 */

/** Ticker prefixes that mean "this price is for N tokens". */
const TICKER_MULTIPLIERS: ReadonlyArray<
    readonly [prefix: string, units: number]
> = [
    ["1M", 1_000_000],
    ["1000", 1000],
];

/**
 * How many tokens one unit of `exchangeSymbol` is priced in (1 for a plain
 * ticker).
 *
 * The prefix alone is not enough to go on: `1INCH`, `10SET`, `0G`, `4EVER` and
 * `67COIN` all start with digits yet quote per token, and Mobee lists a
 * synthetic coin whose symbol is literally `1MBABYDOGE` (it is the 1M unit, not
 * BabyDoge). A ticker only carries a multiplier when the text after the prefix
 * is exactly the coin's own CMC symbol, so `1000SATS` → 1000 for SATS and 1 for
 * a coin named `1000SATS`.
 */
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
