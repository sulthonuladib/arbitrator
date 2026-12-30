/** A gap that closes for less than this still counts as the same one. */
const CLOSED_AFTER_MS = 5000;

type Gap = { openedAt: number; seenAt: number };

/** Remembers since when each gap has been open. */
export class OpenGaps {
    private readonly gaps = new Map<string, Gap>();

    /** The gap is open now. Returns when it opened. */
    seen(key: string, now: number, openedAt = now): number {
        const gap = this.gaps.get(key);

        if (gap && now - gap.seenAt <= CLOSED_AFTER_MS) {
            gap.seenAt = now;

            return gap.openedAt;
        }

        this.gaps.set(key, { openedAt, seenAt: now });

        return openedAt;
    }

    /** Forget the gaps that have closed. */
    sweep(now: number): void {
        for (const [key, gap] of this.gaps) {
            if (now - gap.seenAt > CLOSED_AFTER_MS) this.gaps.delete(key);
        }
    }

    get size(): number {
        return this.gaps.size;
    }
}
