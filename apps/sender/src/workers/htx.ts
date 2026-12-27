import { gunzipSync } from "node:zlib";

import { type Static, Type } from "typebox";
import { Value } from "typebox/value";

import { LocalOrderbook, type RawLevel } from "./local-orderbook";

/** HTX (formerly Huobi) public MBP incremental feed (gzip binary frames). */
export const HTX_FEED_URL = "wss://api.huobi.pro/feed";
export const HTX_QUOTE = "USDT";

/** Levels per side in the MBP channel; the maximum HTX supports is 400. */
export const HTX_MBP_LEVELS = 400;

/** Levels published per side, matching the other orderbook workers. */
export const HTX_PUBLISH_DEPTH = 50;

export type HtxLevel = [price: number, size: number];

export type HtxBook = { asks: HtxLevel[]; bids: HtxLevel[] };

export type HtxSnapshot = {
    seqNum: number;
    bids: HtxLevel[];
    asks: HtxLevel[];
};

export type HtxDelta = {
    seqNum: number;
    prevSeqNum: number;
    bids: HtxLevel[];
    asks: HtxLevel[];
};

export type HtxSubscribeRequest = { sub: string; id: string };

export type HtxUnsubscribeRequest = { unsub: string; id: string };

export type HtxSnapshotRequest = { req: string; id: string };

export type HtxPong = { pong: number };

export type HtxClientFrame =
    | HtxSubscribeRequest
    | HtxUnsubscribeRequest
    | HtxSnapshotRequest
    | HtxPong;

export type HtxAckFrame = {
    type: "ack";
    id: string;
    action: "sub" | "unsub" | "req";
    topic: string;
    snapshot?: HtxSnapshot;
};

export type HtxFrame =
    | { type: "ping"; ts: number }
    | { type: "pong"; ts: number }
    | HtxAckFrame
    | { type: "error"; id?: string; code: string; message: string }
    | { type: "delta"; topic: string; delta: HtxDelta }
    | { type: "other" };

export type HtxDeltaOutcome =
    | { type: "ignored" }
    | { type: "buffered" }
    | { type: "applied"; cmcId: number }
    | { type: "resync"; cmcId: number; reason: string };

export type HtxSnapshotOutcome =
    | { type: "ignored" }
    | { type: "applied"; cmcId: number }
    | { type: "resync"; cmcId: number; reason: string };

const RawLevelSchema = Type.Tuple([
    Type.Union([Type.String(), Type.Number()]),
    Type.Union([Type.String(), Type.Number()]),
]);

/** Levels are checked one by one: a malformed row is skipped, not fatal. */
const LevelRowsSchema = Type.Array(Type.Unknown());

const HtxSnapshotDataSchema = Type.Object({
    seqNum: Type.Number(),
    bids: LevelRowsSchema,
    asks: LevelRowsSchema,
});

const HtxTickSchema = Type.Object({
    seqNum: Type.Number(),
    prevSeqNum: Type.Number(),
    bids: Type.Optional(LevelRowsSchema),
    asks: Type.Optional(LevelRowsSchema),
});

export const HtxPushSchema = Type.Object({
    ch: Type.String(),
    ts: Type.Optional(Type.Number()),
    tick: HtxTickSchema,
});

export const HtxAckSchema = Type.Object({
    id: Type.String(),
    status: Type.Literal("ok"),
    ts: Type.Optional(Type.Number()),
    subbed: Type.Optional(Type.String()),
    unsubbed: Type.Optional(Type.String()),
    rep: Type.Optional(Type.String()),
    data: Type.Optional(HtxSnapshotDataSchema),
});

export const HtxErrorSchema = Type.Object({
    status: Type.Literal("error"),
    id: Type.Optional(Type.String()),
    ts: Type.Optional(Type.Number()),
    "err-code": Type.Optional(Type.Union([Type.String(), Type.Number()])),
    "err-msg": Type.Optional(Type.String()),
});

export const HtxPingSchema = Type.Object({ ping: Type.Number() });

export const HtxPongSchema = Type.Object({ pong: Type.Number() });

/** Any JSON object (an array or a scalar is not a frame). */
const FrameObjectSchema = Type.Object({});

export function topicForSymbol(symbol: string): string {
    const base = symbol.trim().toLowerCase();

    return `market.${base}${HTX_QUOTE.toLowerCase()}.mbp.${HTX_MBP_LEVELS}`;
}

export function subscribeFrame(topic: string, id: string): HtxSubscribeRequest {
    return { sub: topic, id };
}

export function unsubscribeFrame(
    topic: string,
    id: string,
): HtxUnsubscribeRequest {
    return { unsub: topic, id };
}

export function snapshotRequestFrame(
    topic: string,
    id: string,
): HtxSnapshotRequest {
    return { req: topic, id };
}

export function pongFrame(ts: number): HtxPong {
    return { pong: ts };
}

/**
 * HTX reports a rate limit either as `rate-too-many-requests` (REST) or as a
 * `bad-request` whose `err-msg` contains `429 too many request` (WebSocket).
 * The v2 account socket uses code `4000` with `too.many.request`.
 */
export function isHtxRateLimitError(code: string, message: string): boolean {
    const text = `${code} ${message}`.toLowerCase();

    return (
        text.includes("429") ||
        text.includes("too many request") ||
        text.includes("rate-too-many-requests") ||
        text.includes("rate limit") ||
        text.includes("rate-limit") ||
        text.includes("too.many.request")
    );
}

/** Inflate a gzipped binary frame, or decode plain UTF-8 text. */
export function decodeFrame(raw: Uint8Array): string {
    if (raw[0] === 0x1f && raw[1] === 0x8b) {
        return gunzipSync(raw).toString("utf8");
    }

    return Buffer.from(raw).toString("utf8");
}

function rawLevels(rows: Static<typeof LevelRowsSchema>): RawLevel[] {
    const levels: RawLevel[] = [];

    for (const row of rows) {
        if (Value.Check(RawLevelSchema, row)) levels.push(row);
    }

    return levels;
}

function toLevel(row: RawLevel): HtxLevel | undefined {
    const price = Number(row[0]);
    const size = Number(row[1]);

    if (!Number.isFinite(price) || !Number.isFinite(size)) return undefined;

    return [price, size];
}

function toLevels(rows: Static<typeof LevelRowsSchema>): HtxLevel[] {
    const levels: HtxLevel[] = [];

    for (const row of rawLevels(rows)) {
        const level = toLevel(row);

        if (level) levels.push(level);
    }

    return levels;
}

function parseSnapshotData(
    data: Static<typeof HtxSnapshotDataSchema>,
): HtxSnapshot {
    return {
        seqNum: data.seqNum,
        bids: toLevels(data.bids),
        asks: toLevels(data.asks),
    };
}

export function parseFrame(raw: string): HtxFrame | undefined {
    let message;

    try {
        message = JSON.parse(raw);
    } catch {
        return undefined;
    }

    if (Array.isArray(message) || !Value.Check(FrameObjectSchema, message)) {
        return undefined;
    }

    if (Value.Check(HtxPingSchema, message)) {
        return { type: "ping", ts: message.ping };
    }

    if (Value.Check(HtxPongSchema, message)) {
        return { type: "pong", ts: message.pong };
    }

    if (Value.Check(HtxErrorSchema, message)) {
        const code = message["err-code"];

        return {
            type: "error",
            id: message.id,
            code: code === undefined ? "" : String(code),
            message: message["err-msg"] ?? "request failed",
        };
    }

    if (Value.Check(HtxAckSchema, message)) {
        if (message.rep && message.data) {
            return {
                type: "ack",
                id: message.id,
                action: "req",
                topic: message.rep,
                snapshot: parseSnapshotData(message.data),
            };
        }

        if (message.subbed) {
            return {
                type: "ack",
                id: message.id,
                action: "sub",
                topic: message.subbed,
            };
        }

        if (message.unsubbed) {
            return {
                type: "ack",
                id: message.id,
                action: "unsub",
                topic: message.unsubbed,
            };
        }

        return { type: "other" };
    }

    if (Value.Check(HtxPushSchema, message)) {
        return {
            type: "delta",
            topic: message.ch,
            delta: {
                seqNum: message.tick.seqNum,
                prevSeqNum: message.tick.prevSeqNum,
                bids: toLevels(message.tick.bids ?? []),
                asks: toLevels(message.tick.asks ?? []),
            },
        };
    }

    return { type: "other" };
}

type FeedEntry = {
    cmcId: number;
    book: LocalOrderbook;
    synced: boolean;
    sequence?: number;
    buffered: HtxDelta[];
};

const MAX_BUFFERED_DELTAS = 1000;

/**
 * Per-symbol MBP books. A snapshot anchors the buffered delta chain at the
 * matching `seqNum`; any later break drops the book until a fresh snapshot.
 */
export class HtxFeed {
    private readonly entries = new Map<string, FeedEntry>();

    constructor(private readonly maxBuffered: number = MAX_BUFFERED_DELTAS) {}

    /** Register a topic; returns false when it was already known. */
    subscribe(topic: string, cmcId: number): boolean {
        const existing = this.entries.get(topic);

        if (existing) {
            existing.cmcId = cmcId;

            return false;
        }

        this.entries.set(topic, {
            cmcId,
            book: new LocalOrderbook(HTX_MBP_LEVELS),
            synced: false,
            buffered: [],
        });

        return true;
    }

    unsubscribe(topic: string): boolean {
        return this.entries.delete(topic);
    }

    has(topic: string): boolean {
        return this.entries.has(topic);
    }

    listTopics(): string[] {
        return [...this.entries.keys()];
    }

    cmcId(topic: string): number | undefined {
        return this.entries.get(topic)?.cmcId;
    }

    isSynced(topic: string): boolean {
        return this.entries.get(topic)?.synced ?? false;
    }

    /** Drop every local book on disconnect; subscriptions stay registered. */
    clearBooks(): void {
        for (const entry of this.entries.values()) {
            entry.book.clear();
            entry.synced = false;
            entry.sequence = undefined;
            entry.buffered = [];
        }
    }

    /** Best levels for a synced book, or undefined when there is nothing to publish. */
    top(topic: string, depth: number): HtxBook | undefined {
        const entry = this.entries.get(topic);

        if (!entry || !entry.synced) return undefined;

        const top = entry.book.top(depth);

        if (top.bids.length === 0 && top.asks.length === 0) return undefined;

        return {
            bids: top.bids.map((level): HtxLevel => [level.price, level.size]),
            asks: top.asks.map((level): HtxLevel => [level.price, level.size]),
        };
    }

    handleDelta(topic: string, delta: HtxDelta): HtxDeltaOutcome {
        const entry = this.entries.get(topic);

        if (!entry) return { type: "ignored" };

        if (entry.synced && entry.sequence !== undefined) {
            // Duplicate or stale frame after a reconnect/replay.
            if (delta.seqNum <= entry.sequence) return { type: "ignored" };

            if (delta.prevSeqNum === entry.sequence) {
                entry.book.apply(delta.bids, delta.asks);
                entry.sequence = delta.seqNum;

                return { type: "applied", cmcId: entry.cmcId };
            }

            const reason = `sequence gap prev=${delta.prevSeqNum} last=${entry.sequence}`;

            entry.synced = false;
            entry.sequence = undefined;
            entry.book.clear();
            entry.buffered = [delta];

            return { type: "resync", cmcId: entry.cmcId, reason };
        }

        entry.buffered.push(delta);

        if (entry.buffered.length > this.maxBuffered) {
            entry.buffered.splice(0, entry.buffered.length - this.maxBuffered);
        }

        return { type: "buffered" };
    }

    handleSnapshot(topic: string, snapshot: HtxSnapshot): HtxSnapshotOutcome {
        const entry = this.entries.get(topic);

        if (!entry) return { type: "ignored" };

        if (
            entry.synced &&
            entry.sequence !== undefined &&
            snapshot.seqNum <= entry.sequence
        ) {
            return { type: "ignored" };
        }

        const anchor = entry.buffered.findIndex(
            (delta) => delta.prevSeqNum === snapshot.seqNum,
        );

        if (anchor >= 0) {
            entry.book.replace(snapshot.bids, snapshot.asks);

            let sequence = snapshot.seqNum;
            let index = anchor;

            while (index < entry.buffered.length) {
                const delta = entry.buffered[index];

                if (
                    delta === undefined ||
                    delta.prevSeqNum !== sequence ||
                    delta.seqNum <= sequence
                ) {
                    break;
                }

                entry.book.apply(delta.bids, delta.asks);
                sequence = delta.seqNum;
                index += 1;
            }

            if (index === entry.buffered.length) {
                entry.buffered = [];
                entry.sequence = sequence;
                entry.synced = true;

                return { type: "applied", cmcId: entry.cmcId };
            }

            entry.book.clear();
            entry.sequence = undefined;
            entry.synced = false;
            entry.buffered = entry.buffered.slice(index);

            return {
                type: "resync",
                cmcId: entry.cmcId,
                reason: "buffered delta chain broke",
            };
        }

        const lastBuffered = entry.buffered.at(-1);

        if (
            lastBuffered === undefined ||
            snapshot.seqNum >= lastBuffered.seqNum
        ) {
            entry.book.replace(snapshot.bids, snapshot.asks);
            entry.sequence = snapshot.seqNum;
            entry.synced = true;
            entry.buffered = [];

            return { type: "applied", cmcId: entry.cmcId };
        }

        return {
            type: "resync",
            cmcId: entry.cmcId,
            reason: `snapshot seq=${snapshot.seqNum} is older than buffered deltas`,
        };
    }
}
