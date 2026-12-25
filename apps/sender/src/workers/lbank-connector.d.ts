declare module "@lbankcom/lbank-connector" {
    import type WebSocket from "ws";

    /** `console`-shaped; the default writes everything, pings included, to stdout. */
    export type WebSocketAPILogger = {
        debug(...args: unknown[]): void;
        info(...args: unknown[]): void;
        warn(...args: unknown[]): void;
        error(...args: unknown[]): void;
    };

    /** Any value `JSON.parse` can produce. */
    export type JsonValue =
        | string
        | number
        | boolean
        | null
        | JsonValue[]
        | { [key: string]: JsonValue };

    export type JsonObject = { [key: string]: JsonValue };

    export type WebSocketAPIMessage = JsonObject | string;

    export type WebSocketAPIOptions<TOutgoing extends object> = {
        logger?: WebSocketAPILogger;
        /** Default `true`: connect from the constructor. */
        autoConnect?: boolean;
        /** Delay before reconnecting after an unexpected close. Default 5000. */
        reconnectDelay?: number;
        /** Every successful (re)connect. */
        open?: (client: WebSocketAPI<TOutgoing>) => void;
        message?: (message: WebSocketAPIMessage) => void;
        /** A websocket ping frame (answered automatically). */
        ping?: () => void;
        pong?: () => void;
        /** The error itself only goes to `logger.error`. */
        error?: () => void;
        /** An unexpected close, before the reconnect is scheduled. */
        close?: () => void;
    };

    /** V2 subscription action, used by the deprecated module helpers. */
    export type V2Action = "subscribe" | "unsubscribe";

    /** V2 market data helpers (`{ action, subscribe: <topic>, pair }`). */
    export class Market {
        constructor(client: WebSocketAPI<object>);
        /** @deprecated V2 protocol: `kbar` is `1min` … `year`, pair like `eth_btc`. */
        kbar(params: { action: V2Action; kbar: string; pair: string }): void;
        /** @deprecated V2 protocol: depth `10` / `50` / `100`, pair like `eth_btc`. */
        depth(params: {
            action: V2Action;
            depth: "10" | "50" | "100" | number;
            pair: string;
        }): void;
        /** @deprecated V2 protocol. */
        tick(params: { action: V2Action; pair: string }): void;
        /** @deprecated V2 protocol. */
        trade(params: { action: V2Action; pair: string }): void;
    }

    /** V2 private helpers; `subscribeKey` comes from REST `/v2/subscribe/refresh_key.do`. */
    export class Account {
        constructor(client: WebSocketAPI<object>);
        /** @deprecated V2 protocol. */
        assetUpdate(params: { action: V2Action; subscribeKey: string }): void;
    }

    export class Trade {
        constructor(client: WebSocketAPI<object>);
        /** @deprecated V2 protocol; `pair` may be `all`. */
        orderUpdate(params: {
            action: V2Action;
            subscribeKey: string;
            pair: string;
        }): void;
    }

    export class WebSocketAPI<TOutgoing extends object = JsonObject> {
        constructor(baseUrl: string, options?: WebSocketAPIOptions<TOutgoing>);

        readonly baseUrl: string;
        logger: WebSocketAPILogger;
        reconnectDelay: number;
        /** The current socket; replaced on every reconnect. `terminate()` it to force one. */
        ws: WebSocket | undefined;
        /** Set by `disconnect()` so the following close does not reconnect. */
        closeInitiated: boolean;
        /** Pending reconnect, if any. */
        reconnectTimer: ReturnType<typeof setTimeout> | null | undefined;

        isConnected(): boolean;
        isConnecting(): boolean;

        connect(): void;
        /** Cancel a pending reconnect and close without reconnecting. */
        disconnect(): void;
        /** Sends only while connected; otherwise logs a warning and drops it. */
        sendMessage(params: TOutgoing | string): void;

        /** @deprecated V2 heartbeat (`{ action: "ping", ping: id }`). */
        ping(id?: string): void;
        /** @deprecated V2 market data helpers. */
        market(): Market;
        /** @deprecated V2 private asset updates. */
        account(): Account;
        /** @deprecated V2 private order updates. */
        trade(): Trade;
    }
}
