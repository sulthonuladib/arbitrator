/**
 * Caps how often something is requested while still allowing a short burst:
 * `burst` requests are available at once, then one more every `refillMs`.
 */
export class RequestBudget {
    private available: number;
    private refilledAt = Date.now();

    constructor(
        private readonly burst: number,
        private readonly refillMs: number,
    ) {
        this.available = burst;
    }

    /** How long until a request is available; 0 when one is now. */
    wait(): number {
        const now = Date.now();
        const refills = Math.floor((now - this.refilledAt) / this.refillMs);

        this.available = Math.min(this.burst, this.available + refills);
        this.refilledAt += refills * this.refillMs;

        return this.available > 0 ? 0 : this.refilledAt + this.refillMs - now;
    }

    /** Use one request. Returns 0, or how long to wait when none is left. */
    take(): number {
        const waitMs = this.wait();

        if (waitMs === 0) this.available -= 1;

        return waitMs;
    }

    /** A new connection starts with a full budget. */
    reset(): void {
        this.available = this.burst;
        this.refilledAt = Date.now();
    }
}
