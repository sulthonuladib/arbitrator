import type { JsonValue } from "@arbitrator/contracts";
import { type Static, Type } from "typebox";
import { Value } from "typebox/value";

import type { BookSides } from "./protocol";

const REST_DEPTH_URL = "https://indodax.com/api/depth";
const REST_TIMEOUT_MS = 10_000;

const CHANNEL_PREFIX = "market:order-book-";

const NumberLike = Type.Union([Type.String(), Type.Number()]);

const LevelSchema = Type.Object({ price: NumberLike, idr_volume: NumberLike });

/**
 * One side of a push. Indodax sends `null`, not `[]`, when a side is empty.
 * Rows are checked one by one (a bad row is skipped).
 */
const SideSchema = Type.Union([Type.Array(Type.Unknown()), Type.Null()]);

const BookPushSchema = Type.Object({
    result: Type.Object({
        channel: Type.String(),
        data: Type.Object({
            data: Type.Object({ ask: SideSchema, bid: SideSchema }),
        }),
    }),
});

/** `GET /api/depth/<pair>`: `[price, coin amount]` rows. */
export const IndodaxDepthSchema = Type.Object({
    sell: Type.Array(Type.Tuple([NumberLike, NumberLike])),
    buy: Type.Array(Type.Tuple([NumberLike, NumberLike])),
});

type IndodaxDepth = Static<typeof IndodaxDepthSchema>;

export const channelForPair = (pairId: string): string =>
    `${CHANNEL_PREFIX}${pairId}`;

function toLevels(rows: Static<typeof SideSchema>): BookSides["asks"] {
    if (rows === null) return [];

    return rows
        .values()
        .filter((row) => Value.Check(LevelSchema, row))
        .map((row): [number, number] => [
            Number(row.price),
            Number(row.idr_volume),
        ])
        .toArray();
}

/** A book push, or `undefined` for any other frame. */
export function parseBookPush(
    frame: JsonValue,
): { channel: string; book: BookSides } | undefined {
    if (!Value.Check(BookPushSchema, frame)) return undefined;
    const { ask, bid } = frame.result.data.data;

    return {
        channel: frame.result.channel,
        book: { asks: toLevels(ask), bids: toLevels(bid) },
    };
}

/** REST counts volume in coins; the socket (and the receiver) in Rupiah. */
const toIdrLevel = (row: IndodaxDepth["sell"][number]): [number, number] => {
    const price = Number(row[0]);

    return [price, price * Number(row[1])];
};

export function indodaxRestBook(depth: IndodaxDepth): BookSides {
    return {
        asks: depth.sell.map(toIdrLevel),
        bids: depth.buy.map(toIdrLevel),
    };
}

/** GET the book behind a socket channel (`market:order-book-btcidr`). */
export async function fetchIndodaxBook(channel: string): Promise<BookSides> {
    const pairId = channel.slice(CHANNEL_PREFIX.length);

    const response = await fetch(`${REST_DEPTH_URL}/${pairId}`, {
        signal: AbortSignal.timeout(REST_TIMEOUT_MS),
    });

    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const body = await response.json();

    if (!Value.Check(IndodaxDepthSchema, body)) {
        throw new Error("unexpected depth response");
    }

    return indodaxRestBook(body);
}
