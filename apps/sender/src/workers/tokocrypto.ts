import { type Static, Type } from "typebox";
import { Value } from "typebox/value";

/** Legacy (partial-depth) host; the `binance` SDK appends `/stream`. */
export const TOKOCRYSTO_LEGACY_WS_URL = "wss://stream-cloud.tokocrypto.site";

/** Newer (diff) host; the `binance` SDK appends `/stream`. */
export const TOKOCRYSTO_NEW_WS_URL = "wss://stream-toko.2meta.app";

/** Keyless REST depth used to seed a book on the diff host. */
export const TOKOCRYSTO_DEPTH_URL =
    "https://www.tokocrypto.com/open/v1/market/depth";

export const TOKOCRYSTO_QUOTE = "IDR";

/** Partial book depth per side on the legacy host. */
const SNAPSHOT_LEVELS = 20;

/**
 * Levels per side fetched over REST and kept for a diff book. Diffs only name
 * levels that change, so when the best ones are taken the next ones must
 * already be known: keep far more than is published.
 */
export const LOCAL_LEVELS = 1000;

/** Levels per side published from a REST or diff book. */
export const PUBLISH_LEVELS = 50;

export type Level = [price: number, idrNotional: number];

export type Book = { asks: Level[]; bids: Level[] };

/** `[price, quantity]` as sent (`["889231629.00", "0.01344000"]`). */
export const RawLevelSchema = Type.Tuple([
    Type.Union([Type.String(), Type.Number()]),
    Type.Union([Type.String(), Type.Number()]),
]);

export type RawLevel = Static<typeof RawLevelSchema>;

/** `[price, quantity]` as numbers; quantity 0 removes the level. */
export type DiffLevel = [price: number, quantity: number];

export type Snapshot = {
    lastUpdateId: number;
    bids: RawLevel[];
    asks: RawLevel[];
};

export type DepthDiff = {
    /** `U`: first update id in the frame. */
    first: number;
    /** `u`: final update id in the frame. */
    final: number;
    /** `pu`: final update id of the frame this one continues. */
    previous: number;
    bids: DiffLevel[];
    asks: DiffLevel[];
};

export type TokocryptoFrame =
    | {
          type: "snapshot";
          stream: string;
          lastUpdateId: number;
          book: Book;
      }
    | { type: "diff"; stream: string; diff: DepthDiff };

export function snapshotStream(ticker: string): string {
    return `${pairOf(ticker)}@depth${SNAPSHOT_LEVELS}`;
}

/** Subscribe name on the diff host (uncapped incremental book). */
export function diffStream(ticker: string): string {
    return `${pairOf(ticker)}@depth`;
}

function pairOf(ticker: string): string {
    const normalized = ticker.toLowerCase().replace(/_/g, "");

    return normalized.endsWith("idr") ? normalized : `${normalized}idr`;
}

/** The ticker part of a stream name, for log lines (`veloidr@depth` -> VELO). */
export function streamTicker(stream: string): string {
    const pair = stream.split("@")[0] ?? "";
    const base = pair.endsWith("idr") ? pair.slice(0, -3) : pair;

    return base.toUpperCase();
}

export function isStreamTicker(ticker: string): boolean {
    const normalized = ticker.toLowerCase().replace(/_/g, "");

    const base = normalized.endsWith("idr")
        ? normalized.slice(0, -"idr".length)
        : normalized;

    return /^[a-z0-9]{1,20}$/.test(base);
}

export function toLevel(row: RawLevel): Level | undefined {
    const price = Number(row[0]);
    const quantity = Number(row[1]);

    if (!Number.isFinite(price) || !Number.isFinite(quantity)) return undefined;

    return [price, price * quantity];
}

/** Levels are checked one by one: a malformed row is skipped, not fatal. */
const LevelRowsSchema = Type.Array(Type.Unknown());

/** Legacy host: a partial-depth snapshot (no `U`/`u`). */
export const TokocryptoSnapshotEventSchema = Type.Object({
    lastUpdateId: Type.Number(),
    bids: LevelRowsSchema,
    asks: LevelRowsSchema,
});

/** Diff host: `{ e: "depthUpdate", U, u, pu, b, a }`. */
export const TokocryptoDiffEventSchema = Type.Object({
    e: Type.Literal("depthUpdate"),
    U: Type.Number(),
    u: Type.Number(),
    pu: Type.Number(),
    b: LevelRowsSchema,
    a: LevelRowsSchema,
});

export const TokocryptoStreamEventSchema = Type.Union([
    TokocryptoDiffEventSchema,
    TokocryptoSnapshotEventSchema,
]);

/** A combined-stream envelope, as it arrives on `/stream`. */
const EnvelopeSchema = Type.Object({
    stream: Type.String(),
    data: Type.Unknown(),
});

/** `GET /open/v1/market/depth`: `{ code: 0, data: { lastUpdateId, bids, asks } }`. */
export const TokocryptoDepthBodySchema = Type.Object({
    code: Type.Union([Type.Number(), Type.String()]),
    data: Type.Optional(TokocryptoSnapshotEventSchema),
});

export type TokocryptoStreamEvent = Static<typeof TokocryptoStreamEventSchema>;

export type TokocryptoDepthBody = Static<typeof TokocryptoDepthBodySchema>;

function rawLevels(rows: Static<typeof LevelRowsSchema>): RawLevel[] {
    return rows.filter((row) => Value.Check(RawLevelSchema, row));
}

function toLevels(rows: Static<typeof LevelRowsSchema>): Level[] {
    const levels: Level[] = [];

    for (const row of rawLevels(rows)) {
        const level = toLevel(row);

        if (level) levels.push(level);
    }

    return levels;
}

function toDiffLevels(rows: Static<typeof LevelRowsSchema>): DiffLevel[] {
    const levels: DiffLevel[] = [];

    for (const row of rawLevels(rows)) {
        const price = Number(row[0]);
        const quantity = Number(row[1]);

        if (!Number.isFinite(price) || !Number.isFinite(quantity)) continue;
        levels.push([price, quantity]);
    }

    return levels;
}

/** Parse one combined-stream envelope (`{ stream, data }`) from its text. */
export function parseFrame(raw: string): TokocryptoFrame | undefined {
    let message;

    try {
        message = JSON.parse(raw);
    } catch {
        return undefined;
    }

    if (!Value.Check(EnvelopeSchema, message)) return undefined;

    if (!Value.Check(TokocryptoStreamEventSchema, message.data)) {
        return undefined;
    }

    return parseStreamData(message.stream, message.data);
}

export function parseStreamData(
    stream: string,
    event: TokocryptoStreamEvent,
): TokocryptoFrame {
    // The SDK stamps every event with an `e` (snapshots get `e: "depth20"`),
    // so only the full diff shape identifies a diff.
    if (Value.Check(TokocryptoDiffEventSchema, event)) {
        return {
            type: "diff",
            stream,
            diff: {
                first: event.U,
                final: event.u,
                previous: event.pu,
                bids: toDiffLevels(event.b),
                asks: toDiffLevels(event.a),
            },
        };
    }

    return {
        type: "snapshot",
        stream,
        lastUpdateId: event.lastUpdateId,
        book: { asks: toLevels(event.asks), bids: toLevels(event.bids) },
    };
}

export function parseDepthSnapshot(
    body: TokocryptoDepthBody,
): Snapshot | undefined {
    if (Number(body.code) !== 0 || !body.data) return undefined;

    return {
        lastUpdateId: body.data.lastUpdateId,
        bids: rawLevels(body.data.bids),
        asks: rawLevels(body.data.asks),
    };
}

export type ApplyResult = "applied" | "stale" | "gap";

export class TokocryptoBook {
    private readonly bids = new Map<number, number>();
    private readonly asks = new Map<number, number>();
    private sequence: number | undefined;

    constructor(private readonly depth: number = LOCAL_LEVELS) {}

    get seeded(): boolean {
        return this.sequence !== undefined;
    }

    get lastUpdateId(): number | undefined {
        return this.sequence;
    }

    get isEmpty(): boolean {
        return this.bids.size === 0 && this.asks.size === 0;
    }

    clear(): void {
        this.bids.clear();
        this.asks.clear();
        this.sequence = undefined;
    }

    seed(snapshot: Snapshot): void {
        this.clear();
        applyRows(this.bids, snapshot.bids);
        applyRows(this.asks, snapshot.asks);
        trim(this.bids, this.depth, /* keepHighest */ true);
        trim(this.asks, this.depth, /* keepHighest */ false);
        this.sequence = snapshot.lastUpdateId;
    }

    /** Merge one diff; `gap` means the caller must reseed from REST. */
    apply(diff: DepthDiff): ApplyResult {
        if (this.sequence === undefined) return "gap";

        if (diff.final <= this.sequence) return "stale";

        const straddles =
            diff.previous < this.sequence && diff.final >= this.sequence;

        if (diff.previous !== this.sequence && !straddles) return "gap";

        applyDiffLevels(this.bids, diff.bids);
        applyDiffLevels(this.asks, diff.asks);
        trim(this.bids, this.depth, true);
        trim(this.asks, this.depth, false);
        this.sequence = diff.final;

        return "applied";
    }

    /** Best-first top of book as `[price, idr_notional]`. */
    levels(): Book {
        return {
            asks: toPublished(this.asks, false, PUBLISH_LEVELS),
            bids: toPublished(this.bids, true, PUBLISH_LEVELS),
        };
    }
}

/** Turn a REST/depth snapshot into a publishable `[price, idr_notional]` book. */
export function snapshotBook(snapshot: Snapshot): Book {
    const book = new TokocryptoBook();
    book.seed(snapshot);

    return book.levels();
}

function applyRows(side: Map<number, number>, rows: RawLevel[]): void {
    for (const row of rows) {
        const price = Number(row[0]);
        const quantity = Number(row[1]);

        if (!Number.isFinite(price) || !Number.isFinite(quantity)) continue;

        if (quantity <= 0) side.delete(price);
        else side.set(price, quantity);
    }
}

function applyDiffLevels(side: Map<number, number>, rows: DiffLevel[]): void {
    for (const [price, quantity] of rows) {
        if (quantity <= 0) side.delete(price);
        else side.set(price, quantity);
    }
}

function trim(
    side: Map<number, number>,
    depth: number,
    highest: boolean,
): void {
    if (side.size <= depth) return;
    const prices = [...side.keys()].sort((a, b) => (highest ? b - a : a - b));

    for (const price of prices.slice(depth)) side.delete(price);
}

function toPublished(
    side: Map<number, number>,
    highest: boolean,
    depth: number,
): Level[] {
    const prices = [...side.keys()].sort((a, b) => (highest ? b - a : a - b));
    const levels: Level[] = [];

    for (const price of prices) {
        if (levels.length >= depth) break;
        const quantity = side.get(price);

        if (quantity === undefined) continue;
        levels.push([price, price * quantity]);
    }

    return levels;
}
