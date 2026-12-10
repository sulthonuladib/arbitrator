import { describe, expect, test } from "bun:test";

import {
    cryptoCurrencyInfoUrl,
    decodeFrame,
    encodeNamespaceConnect,
    encodePong,
    encodeRequest,
    ORDERBOOK_TOPICS_PER_SOCKET,
    orderBookTopic,
    parseBook,
    parseCatalogue,
    parseTradingInfo,
    rateLimitedTopic,
    socketSignature,
    socketTimestamp,
    socketUrl,
    toLevel,
    tradingInfoUrl,
} from "./pluang";

// Live captures from wss://crypto-socket.pluang.com (2026-12-10).
const ENGINE_OPEN =
    '0{"sid":"s4k2rQGIoxrvFu-WGho5","upgrades":[],"pingInterval":25000,"pingTimeout":20000,"maxPayload":1000000}';
const NAMESPACE_ACK = '40{"sid":"t2pDrl6pgPd7OSR-jBOJ"}';
const NEO_BOOK =
    '42["one_second:crypto:order_book:10041_1",{"cryptocurrencyId":10041,"cryptocurrencySymbol":"NEO","granularity":1,"bids":[{"price":25588,"quantity":30.981831},{"price":25569,"quantity":31.152539},{"price":25546,"quantity":597.144225},{"price":25524,"quantity":590.453031},{"price":25501,"quantity":593.151391},{"price":25478,"quantity":619.336969},{"price":25455,"quantity":146.587394},{"price":25432,"quantity":444.507707},{"price":25409,"quantity":530.209057},{"price":25386,"quantity":595.112564}],"asks":[{"price":26143,"quantity":29.568349},{"price":26161,"quantity":30.32136},{"price":26184,"quantity":605.548495},{"price":26208,"quantity":459.283873},{"price":26231,"quantity":490.769592},{"price":26254,"quantity":507.950896},{"price":26278,"quantity":565.471289},{"price":26301,"quantity":572.345946},{"price":26324,"quantity":421.813056},{"price":26348,"quantity":452.584682}],"totalBidQuantity":4178.636708,"totalAskQuantity":4135.6575379999995,"bidPercentage":53,"askPercentage":47}]';
const RATE_LIMITED =
    '42["rateLimitExceeded",{"message":"Rate limit exceeded for feed type: crypto.orderbook.","topic":"one_second:crypto:order_book:10032_1"}]';
const SIGNATURE_REQUIRED = '44{"message":"Signature is required"}';

// GET .../cryptoCurrencyInfo, trimmed to four rows.
const CATALOGUE = {
    statusCode: 200,
    data: [
        {
            id: 10000,
            symbol: "BTC",
            name: "Bitcoin",
            shortName: "BTC-IDR",
            currencyCode: "IDR",
            exchangeSymbols: { coinmarket: "bitcoin" },
            enableProMode: true,
        },
        {
            id: 10005,
            symbol: "USDT",
            name: "Tether USDT",
            shortName: "USDT-IDR",
            currencyCode: "IDR",
            exchangeSymbols: { coinmarket: "tether" },
            // No live book: the socket publishes nothing for it.
            enableProMode: false,
        },
        {
            id: 10001,
            symbol: "eth",
            name: "Ethereum",
            shortName: "ETH-IDR",
            currencyCode: "IDR",
            enableProMode: true,
        },
        {
            id: 99999,
            symbol: "XAUUSD",
            name: "Gold",
            shortName: "XAU-USD",
            currencyCode: "USD",
            enableProMode: true,
        },
    ],
};

// GET .../trading-info?cryptocurrency=BTC
const TRADING_INFO_BTC = {
    statusCode: 200,
    data: {
        isTradable: true,
        liveOrderBookChannel: "one_second:crypto:order_book:10000_100",
        liveOrderBookChannelPrefix: "one_second:crypto:order_book:10000_",
        precision: 8,
        pricePrecision: 0,
        enableProMode: true,
        enableBuy: true,
        enableSell: true,
        granularity: [100, 1000, 10000, 100000],
        hideOrderBook: false,
    },
};

// GET .../trading-info?cryptocurrency=USDT: a channel exists, but the coin is
// not "pro mode" and the socket never publishes a frame for it. The web
// terminal's Order Book tab says "Order Book tidak tersedia untuk USDT".
const TRADING_INFO_USDT = {
    statusCode: 200,
    data: {
        isTradable: true,
        liveOrderBookChannel: "one_second:crypto:order_book:10005_1",
        liveOrderBookChannelPrefix: "one_second:crypto:order_book:10005_",
        precision: 6,
        pricePrecision: 0,
        enableProMode: false,
        enableBuy: true,
        enableSell: true,
        granularity: [1],
        hideOrderBook: false,
        hideOrderBookText:
            "The orderbook is currently unavailable due to a trading halt.",
    },
};

// GET .../trading-info?cryptocurrency=XRP: a 0.001 price step, and `_1` is
// silently dropped by the server.
const TRADING_INFO_XRP = {
    statusCode: 200,
    data: {
        isTradable: true,
        liveOrderBookChannel: "one_second:crypto:order_book:10008_0.001",
        liveOrderBookChannelPrefix: "one_second:crypto:order_book:10008_",
        granularity: [0.001],
        enableProMode: true,
        hideOrderBook: false,
    },
};

describe("pluang signed socket url", () => {
    test("timestamp is the ISO minute the signature covers", () => {
        expect(socketTimestamp(new Date("2026-12-10T07:58:43.512Z"))).toBe(
            "2026-12-10 07:58:43",
        );
    });

    test("signature is sha256 of socket-service-<secret>-<time>", () => {
        expect(socketSignature("2026-12-10 07:58:43")).toBe(
            "cd335f028164552a2042888f6d04f167f10ba704895ce8cd4a3d3f919dd1ca4d",
        );
    });

    test("url carries a query the server accepts", () => {
        const url = socketUrl(new Date("2026-12-10T07:58:43.512Z"));
        const parsed = new URL(url);
        expect(parsed.protocol).toBe("wss:");
        expect(parsed.host).toBe("crypto-socket.pluang.com");
        expect(parsed.pathname).toBe("/socket.io/");
        expect(parsed.searchParams.get("EIO")).toBe("4");
        expect(parsed.searchParams.get("transport")).toBe("websocket");
        expect(parsed.searchParams.get("x-timestamp")).toBe(
            "2026-12-10 07:58:43",
        );
        expect(parsed.searchParams.get("x-signature")).toMatch(
            /^[0-9a-f]{64}$/,
        );
    });

    test("endpoint urls", () => {
        expect(cryptoCurrencyInfoUrl()).toBe(
            "https://api-pluang.pluang.com/api/v4/asset/cryptocurrency/web/cryptoCurrencyInfo",
        );
        expect(tradingInfoUrl(" eth ")).toBe(
            "https://api-pluang.pluang.com/api/v4/asset/cryptocurrency/web/trading-info?cryptocurrency=ETH",
        );
        expect(orderBookTopic(10041, 1)).toBe(
            "one_second:crypto:order_book:10041_1",
        );
        expect(ORDERBOOK_TOPICS_PER_SOCKET).toBe(4);
    });
});

describe("pluang frames", () => {
    test("engine open, namespace ack, ping", () => {
        expect(decodeFrame(ENGINE_OPEN)).toEqual({
            type: "open",
            sid: "s4k2rQGIoxrvFu-WGho5",
            pingInterval: 25000,
        });
        expect(decodeFrame(NAMESPACE_ACK)).toEqual({
            type: "namespace",
            sid: "t2pDrl6pgPd7OSR-jBOJ",
        });
        expect(decodeFrame("2")).toEqual({ type: "ping" });
        expect(encodePong()).toBe("3");
        expect(encodeNamespaceConnect()).toBe("40");
    });

    test("a missing signature is a connect error", () => {
        expect(decodeFrame(SIGNATURE_REQUIRED)).toEqual({
            type: "connect-error",
            message: "Signature is required",
        });
    });

    test("order book event decodes to [price, idr_notional]", () => {
        const frame = decodeFrame(NEO_BOOK);
        expect(frame.type).toBe("event");
        if (frame.type !== "event") return;
        expect(frame.topic).toBe("one_second:crypto:order_book:10041_1");

        const book = parseBook(frame.payload);
        expect(book?.bids).toHaveLength(10);
        expect(book?.asks).toHaveLength(10);
        // Best bid 25588 x 30.981831 NEO, best ask 26143 x 29.568349 NEO.
        expect(book?.bids[0]).toEqual([25588, 25588 * 30.981831]);
        expect(book?.asks[0]).toEqual([26143, 26143 * 29.568349]);
        expect(book?.asks[1]![0]).toBeGreaterThan(book!.asks[0]![0]);
        expect(book?.bids[1]![0]).toBeLessThan(book!.bids[0]![0]);
    });

    test("rateLimitExceeded names the one refused topic", () => {
        const frame = decodeFrame(RATE_LIMITED);
        expect(rateLimitedTopic(frame)).toBe(
            "one_second:crypto:order_book:10032_1",
        );
        const book = decodeFrame(NEO_BOOK);
        expect(rateLimitedTopic(book)).toBeUndefined();
    });

    test("subscribe frames round-trip", () => {
        expect(
            encodeRequest("subscribe", [
                "one_second:crypto:order_book:10000_100",
            ]),
        ).toBe(
            '42["subscribe",{"topics":["one_second:crypto:order_book:10000_100"]}]',
        );
        expect(
            decodeFrame(
                encodeRequest("unsubscribe", [
                    "one_second:crypto:order_book:1_1",
                ]),
            ),
        ).toMatchObject({ type: "event", topic: "unsubscribe" });
    });

    test("bad levels are dropped instead of poisoning the book", () => {
        expect(toLevel({ price: 0, quantity: 5 })).toBeUndefined();
        expect(toLevel({ price: 10, quantity: 0 })).toBeUndefined();
        expect(toLevel({ price: "x", quantity: 1 })).toBeUndefined();
        expect(toLevel({ price: 10, quantity: 2 })).toEqual([10, 20]);
        expect(parseBook({ bids: [], asks: [] })).toBeUndefined();
        expect(parseBook({ price: 1 })).toBeUndefined();
    });
});

describe("pluang rest payloads", () => {
    test("catalogue maps ticker -> id and the book flag", () => {
        const coins = parseCatalogue(CATALOGUE);
        expect([...coins.keys()]).toEqual(["BTC", "USDT", "ETH"]);
        expect(coins.get("BTC")).toEqual({
            pluangId: 10000,
            symbol: "BTC",
            hasOrderBook: true,
        });
        expect(coins.get("USDT")?.hasOrderBook).toBe(false);
    });

    test("trading info carries the exact channel and price step", () => {
        expect(parseTradingInfo(TRADING_INFO_BTC)).toEqual({
            channel: "one_second:crypto:order_book:10000_100",
            granularity: 100,
            tradable: true,
            proMode: true,
            hideOrderBook: false,
        });
        expect(parseTradingInfo(TRADING_INFO_XRP)?.granularity).toBe(0.001);
    });

    test("a non-pro coin still carries a channel, but no book", () => {
        const usdt = parseTradingInfo(TRADING_INFO_USDT);
        expect(usdt).toEqual({
            channel: "one_second:crypto:order_book:10005_1",
            granularity: 1,
            tradable: true,
            proMode: false,
            hideOrderBook: false,
        });
    });

    test("isTradable is the order-ticket flag, not the book gate", () => {
        // All 346 pro coins are tradable today, so a halted one must still be
        // subscribed: the socket is the only truth about a book.
        const halted = parseTradingInfo({
            statusCode: 200,
            data: {
                isTradable: false,
                liveOrderBookChannel: "one_second:crypto:order_book:10000_100",
                enableProMode: true,
                hideOrderBook: false,
                granularity: [100],
            },
        });
        expect(halted?.channel).toBe("one_second:crypto:order_book:10000_100");
        expect(halted?.tradable).toBe(false);
    });

    test("an invalid ticker (422) has no channel", () => {
        expect(
            parseTradingInfo({
                code: 422,
                error_message: "Invalid Cryptocurrency BTC-IDR",
            }),
        ).toBeUndefined();
    });
});
