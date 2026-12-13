/**
 * KuCoin spot `/market/ticker:<SYM>,<SYM>,...` (verified live 2026-12-13):
 * - at most 100 symbols per topic — more is answered with
 *   `{"type":"error","code":509,"data":"exceed max subscription count limitation of 100 per time"}`;
 * - 300 symbols on one connection (3 topics) all streamed;
 * - each symbol pushes its current ticker right after subscribe, then on every
 *   trade / best-quote change (~1.3 msg/s per symbol on average,
 *   ~400 msg/s for 300 symbols);
 * - an unknown symbol is acked and simply never pushes, so symbols are
 *   validated against `GET /api/v2/symbols` before subscribing.
 * `/market/snapshot:<SYM>` also works (one push per ~2 s with 24 h stats) but is
 * a much heavier frame for the same last price, so it is not used.
 *
 * Push: `{"topic":"/market/ticker:BTC-USDT","type":"message","subject":"trade.ticker","data":{"price":...}}`
 * (`price` = last trade). Connection: `POST /api/v1/bullet-public` gives a
 * token and endpoint; client -> server is limited to 100 messages per 10 s.
 */
export const KUCOIN_BULLET_URL = "https://api.kucoin.com/api/v1/bullet-public";
export const KUCOIN_SYMBOLS_URL = "https://api.kucoin.com/api/v2/symbols";
export const KUCOIN_SYMBOLS_PER_TOPIC = 100;

const TOPIC_PREFIX = "/market/ticker:";

export const pairFor = (symbol: string): string =>
    `${symbol.trim().toUpperCase()}-USDT`;

let requestId = 0;
const frame = (type: "subscribe" | "unsubscribe", pairs: string[]): string =>
    JSON.stringify({
        id: String(++requestId),
        type,
        topic: `${TOPIC_PREFIX}${pairs.join(",")}`,
        privateChannel: false,
        response: true,
    });

export const subscribeFrame = (pairs: string[]): string =>
    frame("subscribe", pairs);
export const unsubscribeFrame = (pairs: string[]): string =>
    frame("unsubscribe", pairs);
export const pingFrame = (): string =>
    JSON.stringify({ id: String(++requestId), type: "ping" });

export type KucoinTickerFrame =
    | { type: "tick"; pair: string; price: number }
    | { type: "error"; message: string }
    | { type: "other" };

type Raw = {
    type?: string;
    topic?: string;
    code?: number;
    data?: { price?: string } | string;
};

export function parseFrame(text: string): KucoinTickerFrame {
    let raw: Raw;
    try {
        raw = JSON.parse(text) as Raw;
    } catch {
        return { type: "other" };
    }
    if (raw.type === "error") {
        return {
            type: "error",
            message:
                `${raw.code ?? ""} ${typeof raw.data === "string" ? raw.data : ""}`.trim(),
        };
    }
    if (raw.type !== "message" || !raw.topic?.startsWith(TOPIC_PREFIX)) {
        return { type: "other" };
    }
    const price = typeof raw.data === "object" ? raw.data.price : undefined;
    if (price === undefined) return { type: "other" };
    return {
        type: "tick",
        pair: raw.topic.slice(TOPIC_PREFIX.length),
        price: Number(price),
    };
}

export type KucoinBullet = { url: string; pingIntervalMs: number };

/** `POST bullet-public` body -> connect URL (with token + connectId). */
export function parseBullet(body: unknown, connectId: string): KucoinBullet {
    const data = (
        body as {
            data?: {
                token?: string;
                instanceServers?: Array<{
                    endpoint?: string;
                    pingInterval?: number;
                }>;
            };
        }
    )?.data;
    const server = data?.instanceServers?.[0];
    if (!data?.token || !server?.endpoint)
        throw new Error("kucoin bullet: no token/endpoint");
    return {
        url: `${server.endpoint}?token=${data.token}&connectId=${connectId}`,
        pingIntervalMs: server.pingInterval ?? 18_000,
    };
}

/** `GET /api/v2/symbols` body -> tradable `<BASE>-USDT` symbols. */
export function parseSymbolsRest(body: unknown): Set<string> {
    const out = new Set<string>();
    const rows = (body as { data?: unknown })?.data;
    if (!Array.isArray(rows)) return out;
    for (const row of rows as Array<{
        symbol?: string;
        quoteCurrency?: string;
        enableTrading?: boolean;
    }>) {
        if (row?.symbol && row.quoteCurrency === "USDT" && row.enableTrading)
            out.add(row.symbol);
    }
    return out;
}
