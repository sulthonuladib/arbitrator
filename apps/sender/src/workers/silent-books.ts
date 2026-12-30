import type { BookSides } from "./protocol";

/** A coin that has not pushed this long after subscribing is fetched. */
const SILENT_AFTER_MS = 10_000;

/** Pause before asking again for a coin whose request failed. */
const RETRY_MS = 30_000;
const MAX_ATTEMPTS = 3;

type Waiting = { dueAt: number; attempts: number; fetching: boolean };

export type SilentBooksOptions = {
    /** Fetch one book over REST; rejects when there is none. */
    fetchBook: (key: string) => Promise<BookSides>;
    /** Called with a fetched book, unless a push arrived in the meantime. */
    onBook: (key: string, book: BookSides) => void;
    /** Least time between two requests; the REST limit is shared per IP. */
    requestIntervalMs: number;
    log: (message: string) => void;
};

/**
 * Some exchanges push a book only when it changes, so a quiet coin has no
 * price after subscribing. This waits for each coin's first push and fetches
 * the book once over REST for those that stay silent.
 */
export class SilentBooks {
    private readonly waiting = new Map<string, Waiting>();
    private timer: ReturnType<typeof setTimeout> | undefined;

    constructor(private readonly options: SilentBooksOptions) {}

    /** Start waiting for a first push (again, after a reconnect). */
    watch(keys: Iterable<string>): void {
        const dueAt = Date.now() + SILENT_AFTER_MS;

        for (const key of keys) {
            this.waiting.set(key, { dueAt, attempts: 0, fetching: false });
        }

        this.schedule();
    }

    /** Stop waiting: the coin pushed or was unsubscribed. */
    forget(key: string): void {
        this.waiting.delete(key);
    }

    private schedule(): void {
        if (this.waiting.size === 0) return;
        this.timer ??= setTimeout(() => {
            this.timer = undefined;
            this.fetchNext();
            this.schedule();
        }, this.options.requestIntervalMs);
    }

    private fetchNext(): void {
        const now = Date.now();

        for (const [key, entry] of this.waiting) {
            if (entry.fetching || entry.dueAt > now) continue;
            entry.fetching = true;
            void this.fetch(key, entry);

            return;
        }
    }

    private async fetch(key: string, entry: Waiting): Promise<void> {
        try {
            const book = await this.options.fetchBook(key);

            // A push arrived during the request, and it is newer than this.
            if (this.waiting.get(key) !== entry) return;
            this.waiting.delete(key);
            this.options.onBook(key, book);
        } catch (error) {
            if (this.waiting.get(key) !== entry) return;
            entry.attempts += 1;
            entry.fetching = false;
            entry.dueAt = Date.now() + RETRY_MS;

            if (entry.attempts < MAX_ATTEMPTS) return;
            this.waiting.delete(key);
            const reason = error instanceof Error ? error.message : "failed";
            this.options.log(`no REST book for silent ${key}: ${reason}`);
        }
    }
}
