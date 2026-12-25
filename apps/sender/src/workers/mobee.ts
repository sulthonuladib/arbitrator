export const MOBEE_WS_URL = "wss://service-v2.mobee.com/ws";
export const MOBEE_QUOTE = "IDR";

/** Stay well under the server's ~1 KB frame limit (25 topics fit, 32 do not). */
export const MAX_FRAME_BYTES = 900;

/** As long as a `randomUUID()`, so size checks match the real frame. */
const ID_PLACEHOLDER = "00000000-0000-0000-0000-000000000000";

export type Level = [price: number, idrNotional: number];

export type Book = { asks: Level[]; bids: Level[] };

export type MobeeRejection = { topic: string | undefined; reason: string };

export type MobeeFrame =
    | { type: "ack"; id: string; rejected: MobeeRejection[] }
    | { type: "event"; topic: string; payload: Uint8Array }
    | { type: "other"; kind: string };

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export const orderBookTopic = (ticker: string): string =>
    `order_book.${ticker.toUpperCase()}_${MOBEE_QUOTE}.current`;

type Field = { no: number; value: number | Uint8Array };

function pushVarint(out: number[], value: number): void {
    let rest = value;

    while (rest > 0x7f) {
        out.push((rest & 0x7f) | 0x80);
        rest = Math.floor(rest / 128);
    }

    out.push(rest);
}

function bytesField(no: number, bytes: Uint8Array): Uint8Array {
    const head: number[] = [];
    pushVarint(head, (no << 3) | 2);
    pushVarint(head, bytes.length);
    const out = new Uint8Array(head.length + bytes.length);
    out.set(head, 0);
    out.set(bytes, head.length);

    return out;
}

function concat(parts: Uint8Array[]): Uint8Array {
    const out = new Uint8Array(
        parts.reduce((sum, part) => sum + part.length, 0),
    );

    let offset = 0;

    for (const part of parts) {
        out.set(part, offset);
        offset += part.length;
    }

    return out;
}

/** Decode one message level. Throws on wire types Mobee never sends. */
export function decodeFields(buffer: Uint8Array): Field[] {
    const fields: Field[] = [];
    let offset = 0;

    const varint = (): number => {
        let result = 0;
        let scale = 1;

        for (;;) {
            if (offset >= buffer.length) throw new Error("truncated varint");
            const byte = buffer[offset++]!;
            result += (byte & 0x7f) * scale;

            if ((byte & 0x80) === 0) return result;
            scale *= 128;
        }
    };

    while (offset < buffer.length) {
        const key = varint();
        const no = Math.floor(key / 8);
        const wireType = key & 7;

        if (wireType === 0) {
            fields.push({ no, value: varint() });
        } else if (wireType === 2) {
            const length = varint();

            if (offset + length > buffer.length) {
                throw new Error("truncated field");
            }

            fields.push({
                no,
                value: buffer.subarray(offset, offset + length),
            });
            offset += length;
        } else {
            throw new Error(`unsupported wire type ${wireType}`);
        }
    }

    return fields;
}

const bytesOf = (fields: Field[], no: number): Uint8Array | undefined => {
    const field = fields.find((item) => item.no === no);

    return field?.value instanceof Uint8Array ? field.value : undefined;
};

const stringOf = (fields: Field[], no: number): string | undefined => {
    const bytes = bytesOf(fields, no);

    return bytes ? decoder.decode(bytes) : undefined;
};

export function encodeRequest(
    id: string,
    method: "subscribe" | "unsubscribe",
    topics: readonly string[],
): Uint8Array {
    const list = concat(
        topics.map((topic) =>
            bytesField(1, bytesField(1, encoder.encode(topic))),
        ),
    );

    return concat([
        bytesField(1, encoder.encode(id)),
        bytesField(2, encoder.encode(method)),
        bytesField(3, list),
    ]);
}

export function encodeRequests(
    method: "subscribe" | "unsubscribe",
    topics: readonly string[],
    nextId: () => string,
    maxBytes: number = MAX_FRAME_BYTES,
): Array<{ id: string; topics: string[]; frame: Uint8Array }> {
    const requests: Array<{ id: string; topics: string[]; frame: Uint8Array }> =
        [];

    let batch: string[] = [];

    const flush = (): void => {
        if (batch.length === 0) return;
        const id = nextId();
        requests.push({
            id,
            topics: batch,
            frame: encodeRequest(id, method, batch),
        });
        batch = [];
    };

    for (const topic of topics) {
        // Measure with a UUID-sized id (the worker uses `randomUUID`).
        const candidate = [...batch, topic];

        if (
            batch.length > 0 &&
            encodeRequest(ID_PLACEHOLDER, method, candidate).length > maxBytes
        ) {
            flush();
        }

        batch.push(topic);
    }

    flush();

    return requests;
}

export function decodeFrame(buffer: Uint8Array): MobeeFrame | undefined {
    let fields: Field[];

    try {
        fields = decodeFields(buffer);
    } catch {
        return undefined;
    }

    const kind = stringOf(fields, 2);

    if (kind === "event") {
        const topic = stringOf(fields, 3);
        const payload = bytesOf(fields, 4);

        if (!topic || !payload) return undefined;

        return { type: "event", topic, payload };
    }

    if (kind === "ack") {
        return {
            type: "ack",
            id: stringOf(fields, 1) ?? "",
            rejected: decodeRejections(bytesOf(fields, 4)),
        };
    }

    return { type: "other", kind: kind ?? "" };
}

function decodeRejections(payload: Uint8Array | undefined): MobeeRejection[] {
    if (!payload || payload.length === 0) return [];

    try {
        return decodeFields(payload)
            .filter(
                (field): field is Field & { value: Uint8Array } =>
                    field.no === 2 && field.value instanceof Uint8Array,
            )
            .map((field) => {
                const inner = decodeFields(field.value);

                return {
                    topic: stringOf(inner, 1),
                    reason: stringOf(inner, 2) ?? "rejected",
                };
            });
    } catch {
        return [{ topic: undefined, reason: "unreadable ack" }];
    }
}

function toLevel(bytes: Uint8Array): Level | undefined {
    const fields = decodeFields(bytes);
    const price = Number(stringOf(fields, 1));
    const quantity = Number(stringOf(fields, 2));

    if (!Number.isFinite(price) || !Number.isFinite(quantity)) return undefined;

    if (price <= 0 || quantity <= 0) return undefined;

    return [price, price * quantity];
}

/** Decode an `order_book.*.current` payload. */
export function decodeBook(payload: Uint8Array): Book | undefined {
    try {
        const asks: Level[] = [];
        const bids: Level[] = [];

        for (const field of decodeFields(payload)) {
            if (!(field.value instanceof Uint8Array)) continue;

            const side =
                field.no === 1 ? asks : field.no === 2 ? bids : undefined;

            if (!side) continue;
            const level = toLevel(field.value);

            if (level) side.push(level);
        }

        return { asks, bids };
    } catch {
        return undefined;
    }
}
