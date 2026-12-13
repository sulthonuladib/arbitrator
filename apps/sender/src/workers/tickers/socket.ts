import WebSocket, { type RawData } from "ws";

/**
 * A websocket that reconnects on its own, for ticker workers. It only owns the
 * connection lifecycle: the worker decides what to send on open (replay every
 * subscription) and how to read frames. Not a worker entry: the build only
 * bundles it into the workers that import it.
 */
export type ReconnectingSocket = {
    /** Send now if open; dropped otherwise (the next `onOpen` replays state). */
    send(data: string | Uint8Array): boolean;
    isOpen(): boolean;
    /** Close for good (shutdown). */
    close(): void;
};

export type ReconnectingSocketOptions = {
    /** Resolved on every (re)connect, so a token can be fetched first (KuCoin). */
    url: () => string | Promise<string>;
    headers?: Record<string, string>;
    onOpen(socket: ReconnectingSocket, reconnected: boolean): void;
    onMessage(
        data: RawData,
        isBinary: boolean,
        socket: ReconnectingSocket,
    ): void;
    /** Called on every drop, before the reconnect delay. */
    onDrop?(reason: string): void;
    /** Application heartbeat: `frame()` is sent every `intervalMs` while open. */
    heartbeat?: { intervalMs: number; frame: () => string | Uint8Array };
    /**
     * Reconnect when nothing arrived for this long (a half-open TCP socket
     * otherwise looks connected forever). Defaults to 60 s; 0 disables.
     */
    idleTimeoutMs?: number;
    reconnectDelayMs?: number;
};

export function createReconnectingSocket(
    options: ReconnectingSocketOptions,
): ReconnectingSocket {
    const reconnectDelayMs = options.reconnectDelayMs ?? 2000;
    const idleTimeoutMs = options.idleTimeoutMs ?? 60_000;

    let ws: WebSocket | undefined;
    let closed = false;
    let connectedOnce = false;
    let heartbeatTimer: ReturnType<typeof setInterval> | undefined;
    let idleTimer: ReturnType<typeof setInterval> | undefined;
    let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
    let lastFrameAt = Date.now();

    const handle: ReconnectingSocket = {
        send(data) {
            if (ws?.readyState !== WebSocket.OPEN) return false;
            ws.send(data);
            return true;
        },
        isOpen: () => ws?.readyState === WebSocket.OPEN,
        close() {
            closed = true;
            clearTimers();
            if (reconnectTimer) clearTimeout(reconnectTimer);
            ws?.close();
        },
    };

    function clearTimers(): void {
        if (heartbeatTimer) clearInterval(heartbeatTimer);
        if (idleTimer) clearInterval(idleTimer);
        heartbeatTimer = undefined;
        idleTimer = undefined;
    }

    function scheduleReconnect(reason: string): void {
        clearTimers();
        if (closed || reconnectTimer) return;
        options.onDrop?.(reason);
        reconnectTimer = setTimeout(() => {
            reconnectTimer = undefined;
            void connect();
        }, reconnectDelayMs);
    }

    async function connect(): Promise<void> {
        if (closed) return;
        let url: string;
        try {
            url = await options.url();
        } catch (error) {
            scheduleReconnect(
                `url: ${error instanceof Error ? error.message : String(error)}`,
            );
            return;
        }

        const socket = new WebSocket(url, { headers: options.headers });
        ws = socket;

        socket.on("open", () => {
            lastFrameAt = Date.now();
            const reconnected = connectedOnce;
            connectedOnce = true;
            if (options.heartbeat) {
                const { intervalMs, frame } = options.heartbeat;
                heartbeatTimer = setInterval(
                    () => handle.send(frame()),
                    intervalMs,
                );
            }
            if (idleTimeoutMs > 0) {
                idleTimer = setInterval(
                    () => {
                        if (Date.now() - lastFrameAt > idleTimeoutMs) {
                            socket.terminate();
                        }
                    },
                    Math.min(idleTimeoutMs, 10_000),
                );
            }
            options.onOpen(handle, reconnected);
        });
        socket.on("message", (data, isBinary) => {
            lastFrameAt = Date.now();
            options.onMessage(data, isBinary, handle);
        });
        socket.on("error", () => {
            // `close` follows and reconnects.
        });
        socket.on("close", (code, reason) => {
            if (ws === socket) ws = undefined;
            scheduleReconnect(`closed ${code} ${reason.toString()}`.trim());
        });
    }

    void connect();
    return handle;
}

/** `RawData` (Buffer | ArrayBuffer | Buffer[]) as one Buffer. */
export function toBuffer(data: RawData): Buffer {
    if (Buffer.isBuffer(data)) return data;
    if (Array.isArray(data)) return Buffer.concat(data);
    return Buffer.from(data);
}

/** Split into chunks of at most `size` (subscribe frames have per-frame caps). */
export function chunk<T>(items: readonly T[], size: number): T[][] {
    const out: T[][] = [];
    for (let i = 0; i < items.length; i += size) {
        out.push(items.slice(i, i + size));
    }
    return out;
}
