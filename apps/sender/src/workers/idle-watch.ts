/** How often silence is checked for. */
const CHECK_INTERVAL_MS = 5000;

/**
 * Notices a connection that is open but dead: no frame of any kind (data,
 * pong, ack) for `timeoutMs`. Such a socket never closes by itself, so its
 * books would keep their last price.
 */
export class IdleWatch {
    private lastFrameAt = 0;
    private timer: ReturnType<typeof setInterval> | undefined;

    constructor(
        private readonly timeoutMs: number,
        private readonly onIdle: () => void,
    ) {}

    /** Watch a new connection, from the moment it starts connecting. */
    start(): void {
        this.stop();
        this.touch();
        this.timer = setInterval(() => {
            if (Date.now() - this.lastFrameAt < this.timeoutMs) return;
            // Counts from zero again, so one silence is reported once.
            this.touch();
            this.onIdle();
        }, CHECK_INTERVAL_MS);
    }

    /** A frame arrived. */
    touch(): void {
        this.lastFrameAt = Date.now();
    }

    stop(): void {
        clearInterval(this.timer);
        this.timer = undefined;
    }
}
