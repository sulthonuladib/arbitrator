import { describe, expect, test } from "bun:test";

import {
    decodeBook,
    decodeFields,
    decodeFrame,
    encodeRequest,
    encodeRequests,
    MAX_FRAME_BYTES,
    orderBookTopic,
} from "./mobee";

// Live captures from wss://service-v2.mobee.com/ws (2026-12-01).
const RENEW_BOOK_EVENT = Buffer.from(
    "EgVldmVudBocb3JkZXJfYm9vay5SRU5FV19JRFIuY3VycmVudCKqBAoMCgM4NzISBTE3MDg4CgkKAzk5ORICNDUKDQoEMTAwMBIFMjYxLjEKDgoEMTAzMhIGOTY4OS45CgwKBDExNDkSBDg3LjgKCwoEMTE3NRIDMTYxCg0KBDExNzgSBTE2NC41ChEKBDEyMDASCTE0OTEzNTYuMwoPCgQxMjUwEgcxMDAwMDAwChEKBDEzMzUSCTI1MjU3MDUuNgoQCgQxMzc1EggxMDAwMDAwMAoLCgQxNzcyEgMzNDgKDgoEMTg4NRIGMTE1MS44CgwKBDE5MDASBDc3LjkKDAoEMjAwMBIEOTQuNgoMCgQyMTAwEgQ1NS4yCg4KBDIxMjESBjg0NzAuMQoMCgQyMTIzEgQ5MjAwCgwKBDIyMjUSBDE1MDAKDQoEMjI0MxIFMTIxMDAKDAoEMjM1MxIEMjEwMAoMCgQyNDIxEgQ1MjAwCg0KBDI0NDESBTExMTAwCgwKBDI0NTISBDEyMDASCwoDNzgzEgQyMS45Eg0KAzc4MBIGMzU3NjU5EgwKAzY1NRIFMTYyLjcSEAoDNjUwEgk2Mjg1NjYxLjgSEAoDNjAwEgk4MzMzMzMzLjMSDgoDNTUwEgc5MDkwOTA5EgwKAzU0MRIFMTg0LjgSDAoDNTM1EgUxODYuORIMCgM1MzASBTExMy4yEg0KAzUyMBIGNTc2OS4yEg0KAzQ3NxIGMjA5Ni40Eg0KAzQ1MRIGMzMyNS45Eg0KAzQyNBIGNDcxNi45KgwIxvS72AYQrKjMyAE=",
    "base64",
);

const REJECTED_ACK = Buffer.from(
    "CgVyZXEtMRIDYWNrIi4SLAobb3JkZXJfYm9vay5OT1BFX0lEUi5jdXJyZW50Eg1Ob3Qgc3VwcG9ydGVkKgwIxvS72AYQsL/NyAE=",
    "base64",
);

describe("mobee", () => {
    test("order book event decodes to [price, idr_notional]", () => {
        const frame = decodeFrame(RENEW_BOOK_EVENT);
        expect(frame?.type).toBe("event");

        if (frame?.type !== "event") return;
        expect(frame.topic).toBe("order_book.RENEW_IDR.current");

        const book = decodeBook(frame.payload);
        expect(book?.asks).toHaveLength(24);
        expect(book?.bids).toHaveLength(13);
        // Best ask 872 x 17088 RENEW, best bid 783 x 21.9 RENEW.
        expect(book?.asks[0]).toEqual([872, 872 * 17088]);
        expect(book?.bids[0]).toEqual([783, 783 * 21.9]);
        expect(book?.asks[1]![0]).toBeGreaterThan(book!.asks[0]![0]);
        expect(book?.bids[1]![0]).toBeLessThan(book!.bids[0]![0]);
    });

    test("ack lists rejected topics", () => {
        expect(decodeFrame(REJECTED_ACK)).toEqual({
            type: "ack",
            id: "req-1",
            rejected: [
                {
                    topic: "order_book.NOPE_IDR.current",
                    reason: "Not supported",
                },
            ],
        });
    });

    test("subscribe request round-trips through the decoder", () => {
        const frame = encodeRequest("id-1", "subscribe", [
            "order_book.BTC_IDR.current",
            "order_book.ETH_IDR.current",
        ]);

        const fields = decodeFields(frame);

        const bytes = (value: number | Uint8Array): Uint8Array => {
            if (!(value instanceof Uint8Array)) throw new Error("not bytes");

            return value;
        };

        const text = (value: number | Uint8Array) =>
            new TextDecoder().decode(bytes(value));

        expect(text(fields[0]!.value)).toBe("id-1");
        expect(text(fields[1]!.value)).toBe("subscribe");

        const topics = decodeFields(bytes(fields[2]!.value)).map((entry) =>
            text(decodeFields(bytes(entry.value))[0]!.value),
        );

        expect(topics).toEqual([
            "order_book.BTC_IDR.current",
            "order_book.ETH_IDR.current",
        ]);
    });

    test("requests are split under the frame limit", () => {
        const topics = Array.from({ length: 240 }, (_, index) =>
            orderBookTopic(`COIN${index}`),
        );

        const requests = encodeRequests("subscribe", topics, () =>
            crypto.randomUUID(),
        );

        expect(requests.length).toBeGreaterThan(1);
        expect(requests.flatMap((item) => item.topics)).toEqual(topics);

        for (const item of requests) {
            expect(item.frame.length).toBeLessThanOrEqual(MAX_FRAME_BYTES);
        }
    });

    test("garbage is not a frame", () => {
        expect(decodeFrame(new Uint8Array([0xff, 0xff, 0xff]))).toBeUndefined();
        expect(decodeBook(new Uint8Array([0x0a, 0x10, 0x01]))).toBeUndefined();
    });

    test("topic uses the upper-case ticker", () => {
        expect(orderBookTopic("nvdax")).toBe("order_book.NVDAX_IDR.current");
    });
});
