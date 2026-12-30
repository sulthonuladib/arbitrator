/** How often a ping is due or an unanswered one is checked for. */
const CHECK_INTERVAL_MS = 1000;

export type LateWatchOptions = {
    /** Pause between two pings; only one is ever unanswered. */
    pingIntervalMs: number;
    /** A ping unanswered for this long means the connection is late. */
    lateMs: number;
    /** Send a ping carrying `ts`, which the server echoes in its pong. */
    ping: (ts: number) => void;
    /** Called on every check for as long as the connection is late. */
    onLate: (waitedMs: number) => void;
};

/**
 * Notices a connection that falls behind. A server that queues its pushes
 * queues its pong behind them, so the wait for a pong is how old the books are.
 * Measured on our own clock only: the server's time may be off. A dead
 * connection never answers, so it is caught the same way.
 */
export class LateWatch {
    private pingedAt = 0;
    private unanswered = false;
    private timer: ReturnType<typeof setInterval> | undefined;

    constructor(private readonly options: LateWatchOptions) {}

    /** A ping is unanswered: the connection may be late, so ask nothing more. */
    get waiting(): boolean {
        return this.unanswered;
    }

    /** Watch a connection that has just opened. */
    start(): void {
        this.stop();
        this.ping();
        this.timer = setInterval(() => this.check(), CHECK_INTERVAL_MS);
    }

    /** A pong arrived; one that answers an older ping is ignored. */
    pong(ts: number): void {
        if (ts === this.pingedAt) this.unanswered = false;
    }

    stop(): void {
        clearInterval(this.timer);
        this.timer = undefined;
        this.unanswered = false;
    }

    private ping(): void {
        this.pingedAt = Date.now();
        this.unanswered = true;
        this.options.ping(this.pingedAt);
    }

    private check(): void {
        const waitedMs = Date.now() - this.pingedAt;

        if (!this.unanswered) {
            if (waitedMs >= this.options.pingIntervalMs) this.ping();

            return;
        }

        if (waitedMs >= this.options.lateMs) this.options.onLate(waitedMs);
    }
}
