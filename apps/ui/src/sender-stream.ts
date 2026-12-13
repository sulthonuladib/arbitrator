import {
    senderStatusEventSchema,
    type OrchestratorStatus,
} from "@arbitrator/contracts";
import { env } from "@arbitrator/env-loader";
import { Value } from "typebox/value";

const senderWsUrl = (path: string) =>
    `${env.SENDER_URL.replace(/^http/, "ws")}${path}`;

type StatusListener = (status: OrchestratorStatus) => void;

export type SenderStream = {
    subscribe(listener: StatusListener): () => void;
    /** Most recent status, if the stream has delivered anything yet. */
    last(): OrchestratorStatus | undefined;
};

/**
 * One shared WebSocket to a sender status stream (`/exchanges/ws` for the
 * orderbook orchestrator, `/tickers/ws` for the ticker one). The sender pushes
 * a `snapshot` on connect and a `status` event on every mutation, so the UI
 * never polls. Connects lazily on the first subscriber and reconnects with
 * backoff while anyone is listening.
 */
export function createSenderStream(path: string): SenderStream {
    const tag = `[sender-stream ${path}]`;
    const listeners = new Set<StatusListener>();
    let socket: WebSocket | null = null;
    let reconnectDelayMs = 500;
    let lastStatus: OrchestratorStatus | undefined;

    function ensureConnected(): void {
        if (socket || listeners.size === 0) return;
        connect();
    }

    function connect(): void {
        const url = senderWsUrl(path);
        let next: WebSocket;
        try {
            next = new WebSocket(url);
        } catch (error) {
            console.error(
                `${tag} connect to ${url} failed: ${error instanceof Error ? error.message : String(error)}`,
            );
            scheduleReconnect(url);
            return;
        }
        socket = next;

        next.addEventListener("open", () => {
            reconnectDelayMs = 500;
            console.log(`${tag} connected to ${url}`);
        });

        next.addEventListener("message", (event) => {
            if (typeof event.data !== "string") return;
            let json: unknown;
            try {
                json = JSON.parse(event.data);
            } catch {
                console.warn(`${tag} dropped non-JSON frame`);
                return;
            }
            // The contracts schemas are Elysia `t` (TypeBox); `Value.Check` is
            // the type guard, so `json` narrows to `SenderStatusEvent` below.
            if (!Value.Check(senderStatusEventSchema, json)) {
                console.warn(
                    `${tag} dropped invalid frame: ${event.data.slice(0, 160)}`,
                );
                return;
            }
            lastStatus = json.status;
            for (const listener of listeners) {
                listener(json.status);
            }
        });

        next.addEventListener("close", (event) => {
            if (socket === next) socket = null;
            console.log(`${tag} closed (code=${event.code}); reconnecting`);
            scheduleReconnect(url);
        });

        next.addEventListener("error", () => {
            try {
                next.close();
            } catch {
                // The close handler schedules the reconnect.
            }
        });
    }

    function scheduleReconnect(url: string): void {
        if (listeners.size === 0) return;
        const delay = reconnectDelayMs;
        reconnectDelayMs = Math.min(reconnectDelayMs * 2, 10_000);
        console.log(`${tag} retrying ${url} in ${delay}ms`);
        setTimeout(() => {
            if (listeners.size > 0 && !socket) connect();
        }, delay);
    }

    return {
        subscribe(listener) {
            listeners.add(listener);
            ensureConnected();
            return () => {
                listeners.delete(listener);
                if (listeners.size === 0) {
                    try {
                        socket?.close();
                    } catch {
                        // Closing a dead socket is a no-op.
                    }
                    socket = null;
                    reconnectDelayMs = 500;
                }
            };
        },
        last: () => lastStatus,
    };
}

/** Orderbook orchestrator (`/exchanges/ws`). */
export const orderbookStream = createSenderStream("/exchanges/ws");

/** Ticker (last-price) orchestrator (`/tickers/ws`). */
export const tickerStream = createSenderStream("/tickers/ws");

export const subscribeToSenderStatus = orderbookStream.subscribe;
export const getLastSenderStatus = orderbookStream.last;
