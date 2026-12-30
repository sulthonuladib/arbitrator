import type { OrderbookUpdate } from "./protocol";

export type PublishedBook = { cmcId: number; at: number };

export type BookOutboxOptions = {
    /** Send one book. Returns `false` when it was dropped. */
    send: (update: OrderbookUpdate) => boolean;
    /** Tell the parent which books were published since the last report. */
    report: (books: PublishedBook[]) => void;
};

/**
 * Sends books and keeps track of them, so the parent knows which book of each
 * coin is the newest. A book that is dropped while RabbitMQ is away is kept and
 * sent again: a quiet coin may not change for hours, and until then its old
 * price would stand. It counts as published from the first try, so readers see
 * that the one in Redis is outdated.
 */
export class BookOutbox {
    /** cmcId -> newest book that could not be sent. */
    private readonly unsent = new Map<number, OrderbookUpdate>();
    /** cmcId -> when its newest book was published, since the last report. */
    private readonly published = new Map<number, number>();

    constructor(private readonly options: BookOutboxOptions) {}

    publish(update: OrderbookUpdate): void {
        this.published.set(update.cmcId, Date.now());

        if (this.options.send(update)) this.unsent.delete(update.cmcId);
        else this.unsent.set(update.cmcId, update);
    }

    /** These coins' books are no longer kept up to date. */
    forget(cmcIds: readonly number[]): void {
        for (const cmcId of cmcIds) {
            this.unsent.delete(cmcId);
            this.published.delete(cmcId);
        }
    }

    /** The connection is gone: what was not sent is too old to send later. */
    dropUnsent(): void {
        this.unsent.clear();
    }

    /** Call regularly: sends what was dropped and reports what was published. */
    flush(): void {
        for (const update of this.unsent.values()) this.publish(update);

        if (this.published.size === 0) return;
        const books = [...this.published].map(([cmcId, at]) => ({ cmcId, at }));
        this.published.clear();
        this.options.report(books);
    }
}
