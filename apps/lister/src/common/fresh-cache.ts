export class FreshCache<T> {
    private generation = 0;
    private cached: { value: T; loadedAt: number } | undefined;
    private inFlight: Promise<T> | undefined;

    constructor(
        private readonly ttlMs: number,
        private readonly load: () => Promise<T>,
        private readonly now: () => number = () => performance.now(),
    ) {}

    invalidate(): void {
        this.generation += 1;
        this.cached = undefined;
        this.inFlight = undefined;
    }

    async get(): Promise<T> {
        const cached = this.cached;

        if (cached && this.now() - cached.loadedAt < this.ttlMs)
            return cached.value;

        if (this.inFlight) {
            const generation = this.generation;

            try {
                const value = await this.inFlight;

                if (generation !== this.generation) return await this.get();

                return value;
            } catch (error) {
                if (generation !== this.generation) return await this.get();

                throw error;
            }
        }

        const generation = this.generation;
        const loadPromise = this.load();
        this.inFlight = loadPromise;

        try {
            const value = await loadPromise;

            if (generation !== this.generation) return await this.get();

            this.cached = { value, loadedAt: this.now() };

            return value;
        } catch (error) {
            if (generation !== this.generation) return await this.get();

            throw error;
        } finally {
            if (this.inFlight === loadPromise) this.inFlight = undefined;
        }
    }
}
