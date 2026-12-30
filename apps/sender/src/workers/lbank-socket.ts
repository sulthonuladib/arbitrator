import {
    WebSocketAPI,
    type WebSocketAPIMessage,
} from "@lbankcom/lbank-connector";

import { LateWatch } from "./late-watch";
import {
    type LbankClientMessage,
    type LbankFrame,
    LBANK_WS_URL,
    parseFrame,
    pingFrame,
    pongFrame,
} from "./lbank";
import { RequestBudget } from "./request-budget";

/** LBank wants a ping at least every 20 s; ours also measure the delay. */
const PING_INTERVAL_MS = 2000;

/** Books arriving later than this: the connection is replaced. */
const LATE_MS = 5000;

/** Pause before the connector reconnects after LBank closes a connection. */
const RECONNECT_DELAY_MS = 2000;

/** A connection that has not opened by now is given up and tried again. */
const OPEN_TIMEOUT_MS = 10_000;

/** Replacements allowed at once, then one more per refill. */
const REPLACE_BURST = 3;
const REPLACE_REFILL_MS = 15_000;

type Client = WebSocketAPI<LbankClientMessage>;

/** Every frame but the heartbeat, which `LbankSocket` handles itself. */
export type LbankDataFrame = Exclude<LbankFrame, { type: "ping" | "pong" }>;

export type LbankSocketOptions = {
    /** A new connection is in use: it holds no subscriptions yet. */
    onOpen: () => void;
    onFrame: (frame: LbankDataFrame) => void;
    /** The connection dropped and there is no replacement yet. */
    onClose: () => void;
    log: { info(message: string): void; error(message: string): void };
    /** The rest is for tests. */
    url?: string;
    lateMs?: number;
    openTimeoutMs?: number;
};

/**
 * One LBank connection that is replaced when it falls behind.
 *
 * On many connections LBank delivers slower than it produces: books arrive
 * later and later (about 1 s more per second), and at some 40 s it closes the
 * connection, or sooner when it keeps getting requests. Even 10 coins on one
 * connection can fall behind, while another one opened at that moment is often
 * fine. So a late connection is swapped for a new one, and stays in use until
 * the new one is open.
 */
export class LbankSocket {
    /** The one in use, and while it is being replaced the next one too. */
    private readonly clients = new Set<Client>();
    private current: Client | undefined;
    private openTimer: ReturnType<typeof setTimeout> | undefined;
    private readonly budget = new RequestBudget(
        REPLACE_BURST,
        REPLACE_REFILL_MS,
    );
    private readonly watch: LateWatch;

    constructor(private readonly options: LbankSocketOptions) {
        this.watch = new LateWatch({
            pingIntervalMs: PING_INTERVAL_MS,
            lateMs: options.lateMs ?? LATE_MS,
            ping: (ts) => this.send(pingFrame(ts)),
            onLate: (waitedMs) => this.replaceLate(waitedMs),
        });
    }

    /** Open a new connection; it takes over from the current one once open. */
    connect(): void {
        // Whatever is still connecting has taken too long.
        for (const client of this.clients) {
            if (!client.isConnected()) this.retire(client);
        }

        const client = this.createClient();
        this.clients.add(client);
        client.connect();
        this.expectOpen();
    }

    send(message: LbankClientMessage): void {
        if (this.isConnected()) this.current?.sendMessage(message);
    }

    isConnected(): boolean {
        return this.current?.isConnected() ?? false;
    }

    /**
     * Whether requests are being answered. Do not send any while they are not:
     * a late connection never answers them, and LBank closes it.
     */
    isResponsive(): boolean {
        return this.isConnected() && !this.watch.waiting;
    }

    close(): void {
        this.watch.stop();
        clearTimeout(this.openTimer);
        this.openTimer = undefined;

        for (const client of this.clients) this.retire(client);
        this.current = undefined;
    }

    private createClient(): Client {
        const client: Client = new WebSocketAPI<LbankClientMessage>(
            this.options.url ?? LBANK_WS_URL,
            {
                autoConnect: false,
                reconnectDelay: RECONNECT_DELAY_MS,
                logger: {
                    debug() {},
                    info() {},
                    warn() {},
                    error: (...args: unknown[]) => {
                        const error = args.find((arg) => arg instanceof Error);

                        // A retired connection's last words do not matter.
                        if (!error || !this.clients.has(client)) return;
                        this.options.log.error(
                            `socket error: ${error.message}`,
                        );
                    },
                },
                open: () => this.onOpen(client),
                message: (message) => this.onMessage(client, message),
                close: () => this.onClose(client),
            },
        );

        return client;
    }

    private onOpen(client: Client): void {
        if (!this.clients.has(client)) {
            this.retire(client);

            return;
        }

        clearTimeout(this.openTimer);
        this.openTimer = undefined;
        this.current = client;

        for (const other of this.clients) {
            if (other !== client) this.retire(other);
        }

        this.watch.start();
        this.options.onOpen();
    }

    private onMessage(client: Client, message: WebSocketAPIMessage): void {
        if (client !== this.current) return;
        const frame = parseFrame(message);

        if (!frame) return;

        if (frame.type === "ping") {
            this.send(pongFrame(frame.ts));

            return;
        }

        if (frame.type === "pong") {
            this.watch.pong(frame.ts);

            return;
        }

        this.options.onFrame(frame);
    }

    private onClose(client: Client): void {
        // A connection that never opened: the connector tries it again.
        if (client !== this.current) return;
        this.current = undefined;
        this.watch.stop();
        this.options.onClose();

        // The connector reconnects by itself, unless its next attempt hangs.
        if (this.openTimer === undefined) this.expectOpen();
    }

    private expectOpen(): void {
        clearTimeout(this.openTimer);
        this.openTimer = setTimeout(
            () => this.connect(),
            this.options.openTimeoutMs ?? OPEN_TIMEOUT_MS,
        );
    }

    private replaceLate(waitedMs: number): void {
        if (this.openTimer !== undefined || this.budget.take() > 0) return;
        this.options.log.info(
            `books are ${Math.round(waitedMs / 1000)}s late, replacing the connection`,
        );
        this.connect();
    }

    /** Drop a connection for good, without the connector reconnecting it. */
    private retire(client: Client): void {
        this.clients.delete(client);
        client.disconnect();
        // A late connection would take as long to finish its closing handshake.
        client.ws?.terminate();
    }
}
