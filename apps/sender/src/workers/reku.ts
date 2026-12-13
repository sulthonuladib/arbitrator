/**
 * Reku (lister slug `rekeningku-com`) wire format. Pure helpers only, so they
 * can be tested without spawning the worker (`orderbooks/reku.ts`).
 *
 * Market data is public:
 * - `GET https://api.reku.id/v2/price` lists every coin as `{ id, cd, ... }`;
 *   `id` is Reku's internal coin id used in websocket topics, `cd` the ticker.
 * - `GET https://api.reku.id/v2/orderbook?symbol=<CD>_IDR` returns the top 40
 *   levels per side as `{ b, s }` (`{ b: null, s: null }` for unknown symbols).
 * - `wss://stream.reku.id/socket/websocket?vsn=2.0.0` is a Phoenix channel
 *   socket. Joining `order:<id>` pushes a full book (`{ bs: { b, s } }`, same
 *   level shape as REST) every time it changes — never on join, hence the REST
 *   seed. Joining an unknown topic is still acked `ok`.
 *
 * A level is `[idr_notional, price, base_volume]`, e.g.
 * `[7086000, "1123470000", 0.0063072445]`.
 */

import { type Static, Type } from "typebox";
import { Value } from "typebox/value";

export const REKU_API_URL = "https://api.reku.id";
export const REKU_WS_URL = "wss://stream.reku.id/socket/websocket?vsn=2.0.0";
export const REKU_QUOTE = "IDR";

const NumberLike = Type.Union([Type.Number(), Type.String()]);

/** `[idr_notional, price, base_volume?]`; checked row by row. */
export const RekuLevelSchema = Type.Array(NumberLike, { minItems: 2 });

/** One side is `null` for an unknown symbol; rows stay unchecked until `toLevels`. */
const RekuSideSchema = Type.Union([Type.Array(Type.Unknown()), Type.Null()]);

/** REST `/v2/orderbook` body, and the `bs` of a websocket push. */
export const RekuBookSchema = Type.Object({
    b: Type.Optional(RekuSideSchema),
    s: Type.Optional(RekuSideSchema),
});

/** `/v2/price`: every coin; rows are checked one by one. */
export const RekuCoinListSchema = Type.Array(Type.Unknown());
const RekuCoinSchema = Type.Object({ id: Type.Number(), cd: Type.String() });

/** Phoenix v2 serializer frame: `[joinRef, ref, topic, event, payload]`. */
export const PhoenixFrameSchema = Type.Tuple([
    Type.Union([Type.String(), Type.Null()]),
    Type.Union([Type.String(), Type.Null()]),
    Type.String(),
    Type.String(),
    Type.Unknown(),
]);

/** An `order:<id>` `data` push. */
const RekuPushSchema = Type.Object({ bs: RekuBookSchema });

/** A `phx_reply` payload. */
const PhoenixReplySchema = Type.Object({ status: Type.String() });

export type RekuLevelRaw = Static<typeof RekuLevelSchema>;

export type RekuBookRaw = Static<typeof RekuBookSchema>;

export type RekuCoinList = Static<typeof RekuCoinListSchema>;

export type Level = [price: number, idrNotional: number];

export type Book = { asks: Level[]; bids: Level[] };

export type PhoenixFrame = Static<typeof PhoenixFrameSchema>;

export const orderTopic = (coinId: number): string => `order:${coinId}`;

export const restSymbol = (ticker: string): string =>
    `${ticker.toUpperCase()}_${REKU_QUOTE}`;

/**
 * lister marks Reku as IDR-quoted, so the receiver expects `[price,
 * idr_notional]`. Reku already reports the IDR notional first, so it is reused
 * as-is instead of recomputed from price * volume.
 */
export function toLevel(row: RekuLevelRaw): Level | undefined {
    const price = Number(row[1]);
    const notional = Number(row[0]);

    if (!Number.isFinite(price) || !Number.isFinite(notional)) return undefined;

    if (price <= 0 || notional <= 0) return undefined;

    return [price, notional];
}

function toLevels(rows: RekuBookRaw["b"]): Level[] {
    const levels: Level[] = [];

    for (const row of rows ?? []) {
        if (!Value.Check(RekuLevelSchema, row)) continue;
        const level = toLevel(row);

        if (level) levels.push(level);
    }

    return levels;
}

/** Normalize a REST body or a websocket `bs` payload. `s` = asks, `b` = bids. */
export function parseBook(book: RekuBookRaw): Book | undefined {
    if (!Array.isArray(book.b) && !Array.isArray(book.s)) return undefined;

    return { asks: toLevels(book.s), bids: toLevels(book.b) };
}

/** Ticker (upper case) -> Reku coin id, from `/v2/price`. */
export function parseCoinIds(coins: RekuCoinList): Map<string, number> {
    const ids = new Map<string, number>();

    for (const coin of coins) {
        if (!Value.Check(RekuCoinSchema, coin)) continue;
        ids.set(coin.cd.toUpperCase(), coin.id);
    }

    return ids;
}

export function parseFrame(raw: string): PhoenixFrame | undefined {
    let frame;

    try {
        frame = JSON.parse(raw);
    } catch {
        return undefined;
    }

    return Value.Check(PhoenixFrameSchema, frame) ? frame : undefined;
}

/** The book inside an `order:<id>` `data` push. */
export function bookFromPush(frame: PhoenixFrame): Book | undefined {
    const payload = frame[4];

    return Value.Check(RekuPushSchema, payload)
        ? parseBook(payload.bs)
        : undefined;
}

/** The `status` of a `phx_reply` (`"ok"` for an accepted join). */
export function replyStatus(frame: PhoenixFrame): string | undefined {
    const payload = frame[4];

    return Value.Check(PhoenixReplySchema, payload)
        ? payload.status
        : undefined;
}
