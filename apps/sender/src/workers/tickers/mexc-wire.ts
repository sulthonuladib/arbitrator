import { PushDataV3ApiWrapper } from "../../vendor/mexc-websocket-proto/gen/PushDataV3ApiWrapper";

/**
 * MEXC spot, protobuf. Verified live 2026-12-13:
 * - per-symbol `spot@public.miniTicker.v3.api.pb@<PAIR>@UTC+8` works (~1 push/s
 *   per symbol) but one connection holds exactly **30** subscriptions; the
 *   31st is answered `Not Subscribed successfully! [...]. Reason： Exceeded
 *   maximum subscription limit!`, and an unknown pair `... Reason： Blocked!`
 *   (both with `code: 0`);
 * - the all-symbols `spot@public.miniTickers.v3.api.pb@UTC+8` is one
 *   subscription carrying every pair (wrapper field 310, items
 *   `{ symbol, price, ... }`), pushed in ~2 s waves, changed pairs only,
 *   ~7.5 KB/s for the whole market.
 * The worker uses the all-symbols channel and filters locally: one socket for
 * any number of coins instead of one per 30. It has no snapshot, so held pairs
 * are seeded from `GET /api/v3/ticker/price`, and validated against
 * `GET /api/v3/exchangeInfo` (status "1" and spot trading allowed) so a halted
 * pair is reported instead of showing a stale seed forever.
 */
export const MEXC_WS_URL = "wss://wbs-api.mexc.com/ws";
export const MEXC_CHANNEL = "spot@public.miniTickers.v3.api.pb@UTC+8";
export const MEXC_PRICES_URL = "https://api.mexc.com/api/v3/ticker/price";
export const MEXC_EXCHANGE_INFO_URL =
    "https://api.mexc.com/api/v3/exchangeInfo";

export const pairFor = (symbol: string): string =>
    `${symbol.trim().toUpperCase()}USDT`;

export const subscribeFrame = (): string =>
    JSON.stringify({ method: "SUBSCRIPTION", params: [MEXC_CHANNEL] });
export const pingFrame = (): string => JSON.stringify({ method: "PING" });

export type MexcTick = { pair: string; price: number };

/** Decode one binary push; non-miniTickers frames give an empty list. */
export function decodeMiniTickers(bytes: Uint8Array): MexcTick[] {
    const message = PushDataV3ApiWrapper.decode(bytes);
    const items = message.publicMiniTickers?.items ?? [];
    return items.map((item) => ({
        pair: item.symbol,
        price: Number(item.price),
    }));
}

/** JSON control frame -> an error message when the subscription failed. */
export function controlError(text: string): string | undefined {
    try {
        const frame = JSON.parse(text) as { code?: number; msg?: string };
        if (typeof frame.msg !== "string") return undefined;
        if (frame.msg.includes("Not Subscribed") || (frame.code ?? 0) !== 0)
            return frame.msg;
    } catch {
        // not JSON
    }
    return undefined;
}

/** `GET /api/v3/ticker/price` body -> pair -> last price. */
export function parsePricesRest(body: unknown): Map<string, number> {
    const out = new Map<string, number>();
    if (!Array.isArray(body)) return out;
    for (const row of body as Array<{ symbol?: string; price?: string }>) {
        if (row?.symbol) out.set(row.symbol, Number(row.price));
    }
    return out;
}

/** `GET /api/v3/exchangeInfo` body -> tradable USDT pairs. */
export function parseExchangeInfo(body: unknown): Set<string> {
    const out = new Set<string>();
    const rows = (body as { symbols?: unknown })?.symbols;
    if (!Array.isArray(rows)) return out;
    for (const row of rows as Array<{
        symbol?: string;
        quoteAsset?: string;
        status?: string;
        isSpotTradingAllowed?: boolean;
    }>) {
        if (
            row?.symbol &&
            row.quoteAsset === "USDT" &&
            row.status === "1" &&
            row.isSpotTradingAllowed
        ) {
            out.add(row.symbol);
        }
    }
    return out;
}
