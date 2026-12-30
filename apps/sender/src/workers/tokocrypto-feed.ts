import {
    type Book,
    type DepthDiff,
    type Snapshot,
    snapshotBook,
    TokocryptoBook,
} from "./tokocrypto";

export type TokocryptoHost = "snapshot" | "diff";

export type FeedEntry = { ticker: string; cmcId: number };

type DiffBook = {
    book: TokocryptoBook;
    /** Diffs that arrived before the REST seed. */
    buffered: DepthDiff[];
};

type TickerState = {
    cmcId: number;
    /** Host that actually delivered frames for this ticker, when known. */
    host?: TokocryptoHost;
    /** Newest publishable, non-empty book. */
    latest?: Book;
    /** Diff book, including one waiting for its REST seed. */
    diff?: DiffBook;
    dirty: boolean;
    /** When the last REST request started; zero after a successful seed. */
    refreshedAt: number;
    /** Bumped on every data change, so an older async result cannot win. */
    revision: number;
    /** Bumped on unsubscribe/disconnect, invalidating in-flight requests. */
    epoch: number;
};

type RestToken = {
    controller: AbortController;
    epoch: number;
    revision: number;
    state: TickerState;
};

export type TokocryptoFeedOptions = {
    fetchSnapshot: (ticker: string, signal: AbortSignal) => Promise<Snapshot>;
    restRetryMs?: number;
    concurrency?: number;
    maxBufferedDiffs?: number;
    now?: () => number;
    log?: (message: string) => void;
    /** A coin's published book no longer follows the exchange. */
    onStalled?: (cmcId: number) => void;
};

export class TokocryptoFeed {
    private readonly fetchSnapshot: TokocryptoFeedOptions["fetchSnapshot"];
    private readonly restRetryMs: number;
    private readonly concurrency: number;
    private readonly maxBufferedDiffs: number;
    private readonly now: () => number;
    private readonly log: (message: string) => void;
    private readonly onStalled: (cmcId: number) => void;

    private readonly states = new Map<string, TickerState>();
    private readonly connected: Record<TokocryptoHost, boolean> = {
        snapshot: false,
        diff: false,
    };

    private readonly queue: string[] = [];
    private readonly queued = new Set<string>();
    private readonly inFlight = new Map<string, RestToken>();

    constructor(options: TokocryptoFeedOptions) {
        this.fetchSnapshot = options.fetchSnapshot;
        this.restRetryMs = options.restRetryMs ?? 5000;
        this.concurrency = options.concurrency ?? 4;
        this.maxBufferedDiffs = options.maxBufferedDiffs ?? 500;
        this.now = options.now ?? Date.now;
        this.log = options.log ?? (() => {});
        this.onStalled = options.onStalled ?? (() => {});
    }

    /** Register symbols; REST seeding starts as soon as a host is connected. */
    subscribe(entries: readonly FeedEntry[]): void {
        for (const entry of entries) {
            const existing = this.states.get(entry.ticker);

            if (existing) {
                existing.cmcId = entry.cmcId;
                continue;
            }

            const state: TickerState = {
                cmcId: entry.cmcId,
                dirty: false,
                refreshedAt: 0,
                revision: 0,
                epoch: 0,
            };

            this.states.set(entry.ticker, state);
            this.requestRest(entry.ticker, true);
        }
    }

    /** Forget the symbol and purge any queued/in-flight REST work for it. */
    unsubscribe(tickers: readonly string[]): void {
        for (const ticker of tickers) {
            if (!this.states.delete(ticker)) continue;
            this.cancelRest(ticker);
        }
    }

    setHostConnected(host: TokocryptoHost, connected: boolean): void {
        if (this.connected[host] === connected) {
            if (connected) this.reseedMissing();

            return;
        }

        this.connected[host] = connected;

        if (!connected) {
            for (const [ticker, state] of this.states) {
                if (this.isEligible(state)) {
                    if (!this.isFollowed(state)) this.onStalled(state.cmcId);
                    continue;
                }

                this.cancelRest(ticker);
                this.dropBook(state);
            }

            return;
        }

        this.reseedMissing();

        // Its changes may have been on the host that was away: fetch it again.
        for (const [ticker, state] of this.states) {
            if (state.host !== undefined || !state.latest) continue;

            if (this.isFollowed(state)) this.requestRest(ticker, true);
        }
    }

    /** Legacy host frame: a complete partial-depth snapshot. */
    handleSnapshot(
        ticker: string,
        book: Book,
        host: TokocryptoHost = "snapshot",
    ): void {
        const state = this.states.get(ticker);

        if (!state) return;
        state.host = host;
        state.revision += 1;

        if (book.bids.length === 0 && book.asks.length === 0) {
            this.dropLatest(state);

            return;
        }

        this.setLatest(state, book);
    }

    /** New host frame: an incremental depth update. */
    handleDiff(
        ticker: string,
        diff: DepthDiff,
        host: TokocryptoHost = "diff",
    ): void {
        const state = this.states.get(ticker);

        if (!state) return;
        state.host = host;

        let diffState = state.diff;

        if (!diffState) {
            diffState = { book: new TokocryptoBook(), buffered: [] };
            state.diff = diffState;
        }

        if (!diffState.book.seeded) {
            diffState.buffered.push(diff);

            if (diffState.buffered.length > this.maxBufferedDiffs) {
                state.diff = undefined;
                state.epoch += 1;
                this.cancelRest(ticker);

                return;
            }

            this.requestRest(ticker, false);

            return;
        }

        const result = diffState.book.apply(diff);

        if (result === "applied") {
            state.revision += 1;

            if (diffState.book.isEmpty) {
                this.dropLatest(state);
            } else {
                this.setLatest(state, diffState.book.levels());
            }

            return;
        }

        if (result === "gap") {
            this.log(`${ticker} diff chain broke, reseeding`);
            state.diff = undefined;
            state.revision += 1;
            this.dropLatest(state);
        }
    }

    /** Publish every changed book and clear the dirty bit. */
    flush(publish: (cmcId: number, book: Book) => void): void {
        for (const state of this.states.values()) {
            if (!state.dirty) continue;
            state.dirty = false;

            if (!state.latest) continue;
            publish(state.cmcId, state.latest);

            if (!this.isFollowed(state)) this.onStalled(state.cmcId);
        }
    }

    private isEligible(state: TickerState): boolean {
        if (state.host === undefined) {
            return this.connected.snapshot || this.connected.diff;
        }

        return this.connected[state.host];
    }

    /**
     * Whether changes of this book would arrive. Until its first frame a coin
     * may be on either host, so that takes both of them.
     */
    private isFollowed(state: TickerState): boolean {
        if (state.host === undefined) {
            return this.connected.snapshot && this.connected.diff;
        }

        return this.connected[state.host];
    }

    private reseedMissing(): void {
        for (const ticker of this.states.keys()) {
            const state = this.states.get(ticker);

            if (!state || state.latest || !this.isEligible(state)) continue;
            this.requestRest(ticker, true);
        }
    }

    private setLatest(state: TickerState, book: Book): void {
        state.latest = book;
        state.dirty = true;
    }

    private dropLatest(state: TickerState): void {
        if (state.latest) this.onStalled(state.cmcId);
        state.latest = undefined;
        state.dirty = false;
    }

    private dropBook(state: TickerState): void {
        this.dropLatest(state);
        state.epoch += 1;
        state.diff = undefined;
        state.refreshedAt = 0;
    }

    private requestRest(ticker: string, force: boolean): void {
        const state = this.states.get(ticker);

        if (!state || !this.isEligible(state)) return;

        if (this.queued.has(ticker) || this.inFlight.has(ticker)) return;

        const now = this.now();

        if (
            !force &&
            state.refreshedAt !== 0 &&
            now - state.refreshedAt < this.restRetryMs
        ) {
            return;
        }

        this.queued.add(ticker);
        this.queue.push(ticker);
        this.drain();
    }

    private drain(): void {
        while (this.inFlight.size < this.concurrency) {
            const ticker = this.queue.shift();

            if (ticker === undefined) return;
            this.queued.delete(ticker);

            const state = this.states.get(ticker);

            if (!state || !this.isEligible(state)) continue;

            const now = this.now();

            const token: RestToken = {
                controller: new AbortController(),
                epoch: state.epoch,
                revision: state.revision,
                state,
            };

            state.refreshedAt = now;
            this.inFlight.set(ticker, token);
            void this.load(ticker, token);
        }
    }

    private async load(ticker: string, token: RestToken): Promise<void> {
        try {
            const snapshot = await this.fetchSnapshot(
                ticker,
                token.controller.signal,
            );

            this.applySnapshot(ticker, token, snapshot);
        } catch (error) {
            if (!token.controller.signal.aborted) {
                const message =
                    error instanceof Error ? error.message : String(error);

                this.log(`depth seed failed for ${ticker}: ${message}`);
            }
        } finally {
            if (this.inFlight.get(ticker) === token) {
                this.inFlight.delete(ticker);
            }

            this.drain();
        }
    }

    private applySnapshot(
        ticker: string,
        token: RestToken,
        snapshot: Snapshot,
    ): void {
        const state = this.states.get(ticker);

        if (
            !state ||
            state !== token.state ||
            state.epoch !== token.epoch ||
            token.controller.signal.aborted
        ) {
            return;
        }

        const diffState = state.diff;

        if (diffState) {
            if (!diffState.book.seeded) {
                // Seeding a diff book: buffered diffs are replayed below, so a
                // revision change from those frames is expected, not stale.
                diffState.book.seed(snapshot);
                let gap = false;

                for (const diff of diffState.buffered.splice(0)) {
                    if (diffState.book.apply(diff) === "gap") {
                        gap = true;

                        break;
                    }
                }

                state.revision += 1;
                state.refreshedAt = 0;

                if (gap) {
                    this.log(
                        `${ticker} buffered diffs do not chain, reseeding`,
                    );
                    state.diff = undefined;
                    this.applyRestBook(state, snapshot);

                    return;
                }

                if (diffState.book.isEmpty) {
                    this.dropLatest(state);
                } else {
                    this.setLatest(state, diffState.book.levels());
                }

                return;
            }

            // A live diff arrived after this request started: keep it.
            if (state.revision !== token.revision) return;

            if (this.isEmptySnapshot(snapshot)) {
                state.diff = undefined;
                state.revision += 1;
                this.dropLatest(state);

                return;
            }

            // Seed the chained book from the fresh REST snapshot as well, so
            // the next diff continues this sequence instead of gapping.
            diffState.book.seed(snapshot);
            diffState.buffered.length = 0;
            state.revision += 1;
            state.refreshedAt = 0;
            this.setLatest(state, diffState.book.levels());

            return;
        }

        // Without a diff book, any frame that arrived during the fetch is
        // newer than this snapshot (revision guard also handles same-ms ties).
        if (state.revision !== token.revision) return;

        if (this.isEmptySnapshot(snapshot)) {
            this.dropLatest(state);

            return;
        }

        state.revision += 1;
        state.refreshedAt = 0;
        this.applyRestBook(state, snapshot);
    }

    private applyRestBook(state: TickerState, snapshot: Snapshot): void {
        const book = snapshotBook(snapshot);

        if (book.bids.length === 0 && book.asks.length === 0) {
            this.dropLatest(state);

            return;
        }

        state.latest = book;
        state.dirty = true;
    }

    private isEmptySnapshot(snapshot: Snapshot): boolean {
        return snapshot.bids.length === 0 && snapshot.asks.length === 0;
    }

    private cancelRest(ticker: string): void {
        this.queued.delete(ticker);
        const index = this.queue.indexOf(ticker);

        if (index >= 0) this.queue.splice(index, 1);

        const token = this.inFlight.get(ticker);

        if (!token) return;
        token.controller.abort();
        this.inFlight.delete(ticker);
    }
}
