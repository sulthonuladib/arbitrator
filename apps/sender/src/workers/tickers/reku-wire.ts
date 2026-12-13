import { parseFrame } from "../reku";

/**
 * Reku (lister slug `rekeningku-com`) last-price wire format. Pure helpers for
 * `tickers/reku.ts`; Phoenix framing comes from `workers/reku.ts`.
 *
 * Joining the `market` topic (`["1","1","market","phx_join",{}]`) streams
 * every coin as it changes: `[null,null,"market","data",{"c":"BTC","cl":<last>,
 * "mp":<market price>,"bp","sp",...}]`. Delta only (~170 coins in a minute), so
 * coins are seeded from `GET api.reku.id/v2/price` (`[{ cd, c }]`), which only
 * lists ~44 coins: the rest wait for their first trade.
 */
export const REKU_PRICE_URL = "https://api.reku.id/v2/price";
export const MARKET_TOPIC = "market";

export const rekuCode = (symbol: string): string => symbol.toUpperCase();

export const encodeJoin = (ref: string): string =>
    JSON.stringify([ref, ref, MARKET_TOPIC, "phx_join", {}]);

export const encodeHeartbeat = (ref: string): string =>
    JSON.stringify([null, ref, "phoenix", "heartbeat", {}]);

export type RekuRead =
    | { type: "price"; code: string; price: number }
    | { type: "join"; ok: boolean; reason?: string }
    | { type: "close" }
    | { type: "other" };

const positive = (value: unknown): number | undefined => {
    const price = Number(value);
    return Number.isFinite(price) && price > 0 ? price : undefined;
};

export function parseRead(raw: string): RekuRead {
    const frame = parseFrame(raw);
    if (!frame) return { type: "other" };
    const [, , topic, event, payload] = frame;
    if (topic !== MARKET_TOPIC) return { type: "other" };
    if (event === "data") {
        const tick = payload as { c?: unknown; cl?: unknown; mp?: unknown };
        if (typeof tick?.c !== "string") return { type: "other" };
        // `cl` is the last trade; `mp` (market price) is the same number in
        // every frame seen, used only if `cl` is missing.
        const price = positive(tick.cl) ?? positive(tick.mp);
        if (price === undefined) return { type: "other" };
        return { type: "price", code: tick.c.toUpperCase(), price };
    }
    if (event === "phx_reply") {
        const reply = payload as { status?: string; response?: unknown };
        return reply?.status === "ok"
            ? { type: "join", ok: true }
            : {
                  type: "join",
                  ok: false,
                  reason: JSON.stringify(reply?.response ?? reply),
              };
    }
    if (event === "phx_close" || event === "phx_error")
        return { type: "close" };
    return { type: "other" };
}

/** `/v2/price` body -> code (upper case) -> last. */
export function parsePriceList(body: unknown): Map<string, number> {
    const out = new Map<string, number>();
    if (!Array.isArray(body)) return out;
    for (const coin of body as Array<{ cd?: unknown; c?: unknown }>) {
        if (typeof coin?.cd !== "string") continue;
        const price = positive(coin.c);
        if (price !== undefined) out.set(coin.cd.toUpperCase(), price);
    }
    return out;
}
