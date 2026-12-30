import { type ExchangeLiveBooks, quoteField } from "@arbitrator/contracts";

/** Longer than a normal reconnect, so a coin does not blink off during one. */
const GRACE_MS = 10_000;

/** A book in Redis may be this much older than the newest published one. */
const MAX_LAG_MS = 10_000;

type LiveCoin = {
    /** When the sender last said that this coin's book is up to date. */
    seenAt: number;
    /** When it published the newest one. */
    publishedAt: number;
};

/**
 * Which books in Redis can be trusted. An exchange sends a quiet coin's book
 * only when it changes, so the age of a book does not tell whether it is still
 * right. The sender knows: it reports the coins whose book follows the exchange
 * and when it published the newest one. Redis has to have that one, or books
 * are not getting through. When the sender itself does not answer, every coin
 * runs out of its grace time.
 */
export class LiveCoins {
    /** By `quoteField`. */
    private readonly coins = new Map<string, LiveCoin>();

    /** Take in the sender's current books. */
    update(
        exchanges: readonly ExchangeLiveBooks[],
        idBySlug: ReadonlyMap<string, number>,
        now: number,
    ): void {
        for (const { exchangeSlug, books } of exchanges) {
            const exchangeId = idBySlug.get(exchangeSlug);

            if (exchangeId === undefined) continue;

            for (const { cmcId, at } of books) {
                this.coins.set(quoteField(exchangeId, cmcId), {
                    seenAt: now,
                    publishedAt: at,
                });
            }
        }

        for (const [field, { seenAt }] of this.coins) {
            if (now - seenAt > GRACE_MS) this.coins.delete(field);
        }
    }

    /** Whether the book stored for `field`, published at `bookAt`, is right. */
    has(field: string, bookAt: number, now: number): boolean {
        const coin = this.coins.get(field);

        return (
            coin !== undefined &&
            now - coin.seenAt <= GRACE_MS &&
            bookAt >= coin.publishedAt - MAX_LAG_MS
        );
    }
}
