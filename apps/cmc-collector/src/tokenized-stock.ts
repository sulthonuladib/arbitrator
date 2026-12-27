/**
 * Tokenized stocks/ETFs/funds (xStock, bStock, Ondo, Reality, Robinhood,
 * derivatives) are synthetic equity products, not crypto coins: their names
 * carry one of these markers. The plain `ONDO` coin and `Ondo US Dollar Yield`
 * are real coins and must not match — only the parenthesised `(Ondo)` issuer
 * marker or a `Tokenized`/`Tokenised` word does.
 */
const TOKENIZED_STOCK_PATTERNS: readonly RegExp[] = [
    /\btokeni[sz]ed\b/i,
    /\bxstocks?\b/i,
    /\bbstocks?\b/i,
    /\((?:ondo|reality|robinhood|derivatives?)\)/i,
    /\bpre[\s-]?ipo\b/i,
];

/** True when a coin name/slug marks a tokenized stock/ETF/fund product. */
export function isTokenizedStock(
    name: string | undefined,
    slug?: string,
): boolean {
    for (const part of [name, slug]) {
        const text = part?.trim();

        if (!text) continue;

        if (TOKENIZED_STOCK_PATTERNS.some((pattern) => pattern.test(text))) {
            return true;
        }
    }

    return false;
}
