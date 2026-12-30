import type { JsonValue } from "@arbitrator/contracts";
import { type Static, Type } from "typebox";
import { Value } from "typebox/value";

import type { BookSides } from "./protocol";

export const ASTER_WS_URL = "wss://sstream.asterdex.com/stream";

const REST_DEPTH_URL = "https://sapi.asterdex.com/api/v1/depth";
const REST_TIMEOUT_MS = 10_000;

/** Book levels per side, on the socket and over REST. */
const LEVELS = 20;
const STREAM_SUFFIX = `@depth${LEVELS}`;

const LevelSchema = Type.Tuple([Type.String(), Type.String()]);

/**
 * A push holds the full top 20, not a change to it. The docs call the sides
 * `bids`/`asks`, but the socket really sends `b`/`a`.
 */
const BookPushSchema = Type.Object({
    stream: Type.String(),
    data: Type.Object({
        b: Type.Array(LevelSchema),
        a: Type.Array(LevelSchema),
    }),
});

/** `GET /api/v1/depth`. */
export const AsterDepthSchema = Type.Object({
    bids: Type.Array(LevelSchema),
    asks: Type.Array(LevelSchema),
});

const AckSchema = Type.Object({ id: Type.Number() });

const ErrorSchema = Type.Object({
    code: Type.Number(),
    msg: Type.String(),
});

/** Aster's stream for a coin's USDT market (`BTC` -> `btcusdt@depth20`). */
export const streamForSymbol = (symbol: string): string =>
    `${symbol.toLowerCase()}usdt${STREAM_SUFFIX}`;

const toLevel = (row: Static<typeof LevelSchema>): [number, number] => [
    Number(row[0]),
    Number(row[1]),
];

export type AsterFrame =
    | { type: "book"; stream: string; book: BookSides }
    | { type: "ack"; id: number }
    | { type: "error"; message: string };

/** Reads one socket frame; `undefined` for anything unknown. */
export function parseAsterFrame(frame: JsonValue): AsterFrame | undefined {
    if (Value.Check(BookPushSchema, frame)) {
        return {
            type: "book",
            stream: frame.stream,
            book: {
                asks: frame.data.a.map(toLevel),
                bids: frame.data.b.map(toLevel),
            },
        };
    }

    // An error may carry the request `id` too, so it is checked before acks.
    if (Value.Check(ErrorSchema, frame)) {
        return { type: "error", message: `${frame.code} ${frame.msg}` };
    }

    if (Value.Check(AckSchema, frame)) return { type: "ack", id: frame.id };

    return undefined;
}

export function asterRestBook(
    depth: Static<typeof AsterDepthSchema>,
): BookSides {
    return { asks: depth.asks.map(toLevel), bids: depth.bids.map(toLevel) };
}

/** GET the book behind a stream (`btcusdt@depth20`). */
export async function fetchAsterBook(stream: string): Promise<BookSides> {
    const url = new URL(REST_DEPTH_URL);
    url.searchParams.set(
        "symbol",
        stream.slice(0, -STREAM_SUFFIX.length).toUpperCase(),
    );
    url.searchParams.set("limit", String(LEVELS));

    const response = await fetch(url, {
        signal: AbortSignal.timeout(REST_TIMEOUT_MS),
    });

    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const body = await response.json();

    if (!Value.Check(AsterDepthSchema, body)) {
        throw new Error("unexpected depth response");
    }

    return asterRestBook(body);
}
