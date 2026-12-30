import type { OrderbookPublisher, OrderbookUpdate } from "./protocol";

/** At most one book per coin is forwarded to RabbitMQ per interval. */
export const SEND_INTERVAL_MS = 1000;

/** How often held books are checked; the longest a due book can wait. */
const FLUSH_INTERVAL_MS = 100;

/**
 * Builds the book to publish. It runs only when a book is really sent, so
 * local books are not sorted for updates that are replaced before then.
 * `undefined` sends nothing (the book was cleared or is not usable).
 */
export type ReadUpdate = () => OrderbookUpdate | undefined;

/**
 * Limits each coin to one book per interval without losing the newest one: a
 * coin that was quiet is sent at once, a busy one keeps only its latest book
 * and sends it when the interval ends. Dropping that last update instead would
 * leave an old price standing until the exchange pushes again.
 */
export class LatestSender {
    private readonly sentAt = new Map<string, number>();
    private readonly held = new Map<string, ReadUpdate>();
    private timer: ReturnType<typeof setTimeout> | undefined;

    constructor(
        private readonly publisher: Pick<OrderbookPublisher, "publish">,
    ) {}

    /** Send the book now, or hold it (replacing an older held one). */
    offer(key: string, read: ReadUpdate): void {
        if (this.isDue(key, Date.now())) {
            this.held.delete(key);
            this.send(key, read);

            return;
        }

        this.held.set(key, read);
        this.schedule();
    }

    /** Drop everything known about a coin (it was unsubscribed). */
    forget(key: string): void {
        this.held.delete(key);
        this.sentAt.delete(key);
    }

    /** Drop every held book and stop the timer. */
    stop(): void {
        clearTimeout(this.timer);
        this.timer = undefined;
        this.held.clear();
        this.sentAt.clear();
    }

    private isDue(key: string, now: number): boolean {
        const sentAt = this.sentAt.get(key);

        return sentAt === undefined || now - sentAt >= SEND_INTERVAL_MS;
    }

    private send(key: string, read: ReadUpdate): void {
        const update = read();

        if (!update) return;
        this.sentAt.set(key, Date.now());
        this.publisher.publish(update);
    }

    private schedule(): void {
        this.timer ??= setTimeout(() => {
            this.timer = undefined;
            this.flush();
        }, FLUSH_INTERVAL_MS);
    }

    private flush(): void {
        const now = Date.now();

        for (const [key, read] of this.held) {
            if (!this.isDue(key, now)) continue;
            this.held.delete(key);
            this.send(key, read);
        }

        if (this.held.size > 0) this.schedule();
    }
}
