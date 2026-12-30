import { Type } from "typebox";
import { Value } from "typebox/value";

import type { BookSides } from "./protocol";

const REST_DEPTH_URL = "https://api.gateio.ws/api/v4/spot/order_book";
const REST_TIMEOUT_MS = 10_000;

/** Levels per side, the same on the socket and over REST. */
export const GATE_DEPTH = 50;

const LevelSchema = Type.Tuple([Type.String(), Type.String()]);

/** `GET /spot/order_book`: `{ asks: [[price, amount]], bids: [...] }`. */
export const GateDepthSchema = Type.Object({
    asks: Type.Array(LevelSchema),
    bids: Type.Array(LevelSchema),
});

type GateLevel = [price: string, amount: string];

export type GateDepth = { asks: GateLevel[]; bids: GateLevel[] };

const toLevel = (row: GateLevel): [number, number] => [
    Number(row[0]),
    Number(row[1]),
];

/** Socket pushes and REST answers list their levels the same way. */
export function gateBook(depth: GateDepth): BookSides {
    return { asks: depth.asks.map(toLevel), bids: depth.bids.map(toLevel) };
}

/** GET one book; `pair` is Gate's name for it, e.g. `BTC_USDT`. */
export async function fetchGateBook(pair: string): Promise<BookSides> {
    const url = new URL(REST_DEPTH_URL);
    url.searchParams.set("currency_pair", pair);
    url.searchParams.set("limit", String(GATE_DEPTH));

    const response = await fetch(url, {
        signal: AbortSignal.timeout(REST_TIMEOUT_MS),
    });

    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const body = await response.json();

    if (!Value.Check(GateDepthSchema, body)) {
        throw new Error("unexpected depth response");
    }

    return gateBook(body);
}
