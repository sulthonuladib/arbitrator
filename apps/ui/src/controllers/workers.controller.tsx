import type { OrchestratorStatus } from "@arbitrator/contracts";
import type { ExchangeSelect } from "@arbitrator/lister/types";
import { Elysia, redirect, t } from "elysia";

import { BaseLayout } from "../helpers/BaseLayout";
import { type AppClients, clientsPlugin } from "../plugins/clients";
import { htmx } from "../plugins/htmx";
import {
    orderbookStream,
    tickerStream,
    type SenderStream,
} from "../sender-stream";
import {
    ORDERBOOK_FEED,
    TICKER_FEED,
    type WorkerFeed,
} from "../views/components/ExchangeWorkerRow";
import { PageHeading } from "../views/components/PageHeading";
import {
    renderWorkerRow,
    type WorkersData,
    WorkersPage,
    WorkersResults,
    wrapWorkerRowPartial,
} from "../views/pages/WorkersPage";

const slugParam = t.Object({ slug: t.String({ minLength: 1 }) });

/**
 * Eden reports a failed call as `{ status, value }`. Elysia keeps the status
 * union wide (`unknown`) when a route declares several statuses, so only
 * `value` is used here — never treat `status` as a number.
 */
type SenderCallError = { status: unknown; value: unknown } | null | undefined;

/** Sender failures arrive as `{ message }` (501) or a validation body. */
function senderErrorMessage(error: SenderCallError, fallback: string): string {
    if (!error) return fallback;
    const value = error.value;
    if (typeof value === "string" && value.length > 0) return value;
    if (value && typeof value === "object") {
        const record = value as { message?: unknown; summary?: unknown };
        if (typeof record.message === "string" && record.message.length > 0) {
            return record.message;
        }
        if (typeof record.summary === "string" && record.summary.length > 0) {
            return record.summary;
        }
    }
    return fallback;
}

type Sender = AppClients["sender"];

type SenderStatusRead = Promise<{
    data: OrchestratorStatus | null;
    error: SenderCallError;
}>;

/**
 * Everything that differs between the orderbook and the ticker orchestrator:
 * which sender endpoints to call, which status stream to follow, and which
 * row ids / action URLs to render.
 */
type FeedSpec = {
    name: string;
    feed: WorkerFeed;
    stream: SenderStream;
    status(sender: Sender): SenderStatusRead;
    start(sender: Sender, slug: string): Promise<{ error: SenderCallError }>;
    stop(sender: Sender, slug: string): Promise<{ error: SenderCallError }>;
    reconcile(sender: Sender): Promise<{ error: SenderCallError }>;
};

/**
 * Exchange list from the last snapshot (`GET /workers`, `.../list`). The
 * sender only knows slugs, so every render needs these names. Shared by both
 * feeds; refreshed on every snapshot, never re-requested per event.
 */
let cachedExchanges: ExchangeSelect[] = [];

async function loadExchangeList(
    lister: AppClients["lister"],
): Promise<ExchangeSelect[] | null> {
    const { data, error } = await lister.exchange.get({
        // The lister schema declares these as defaults, which Elysia applies on
        // the server; Eden types the whole query, so pass them explicitly.
        query: {
            page: 1,
            limit: -1,
            search: "",
            searchBy: "name",
            orderBy: "id",
            order: "asc",
        },
    });
    if (error || !data) return null;
    cachedExchanges = data.data;
    return data.data;
}

type BrowserSocket = {
    readyState: number;
    send(data: unknown): unknown;
};

/**
 * One orchestrator's live table. The sender pushes its full status on every
 * mutation; the UI renders every exchange row, compares it with the last row
 * it sent (`lastPushedRows`, also updated by the write endpoints so a row is
 * never sent twice for the same state) and pushes only the changed rows as
 * `<hx-partial>` fragments. `outerMorph` keeps focus and scroll inside a row
 * across a push. The sender subscription runs only while a browser is
 * connected.
 */
function createWorkerFeed(spec: FeedSpec) {
    const tag = `[${spec.name}-ws]`;
    const lastPushedRows = new Map<string, string>();
    const browserSockets = new Set<BrowserSocket>();
    let unsubscribeSender: (() => void) | null = null;

    const render = (status: OrchestratorStatus, exchange: ExchangeSelect) =>
        renderWorkerRow(status, exchange, spec.feed);
    const wrap = (slug: string, html: string) =>
        wrapWorkerRowPartial(slug, html, spec.feed);

    async function load({ lister, sender }: AppClients): Promise<WorkersData> {
        const { data, error } = await spec.status(sender);
        if (error || !data) {
            return {
                ok: false,
                message: senderErrorMessage(
                    error,
                    "Unable to reach the sender.",
                ),
            };
        }
        const exchanges = await loadExchangeList(lister);
        if (!exchanges) {
            return { ok: false, message: "Unable to load exchanges." };
        }
        return { ok: true, status: data, exchanges };
    }

    /** Render rows that differ from the last push, and remember them. */
    function changedRows(status: OrchestratorStatus): string[] {
        const changed: string[] = [];
        const present = new Set<string>();
        for (const exchange of cachedExchanges) {
            present.add(exchange.slug);
            const html = render(status, exchange);
            if (lastPushedRows.get(exchange.slug) !== html) {
                lastPushedRows.set(exchange.slug, html);
                changed.push(wrap(exchange.slug, html));
            }
        }
        // An exchange removed from the lister list no longer has a row.
        for (const slug of lastPushedRows.keys()) {
            if (!present.has(slug)) lastPushedRows.delete(slug);
        }
        return changed;
    }

    function broadcast(status: OrchestratorStatus): void {
        if (browserSockets.size === 0) return;
        const changed = changedRows(status);
        if (changed.length === 0) return;

        const payload = changed.join("");
        let sent = 0;
        for (const ws of browserSockets) {
            if (ws.readyState === 1) {
                ws.send(payload);
                sent += 1;
            }
        }
        console.log(
            `${tag} pushed ${changed.length} changed row(s) of ${cachedExchanges.length} to ${sent}/${browserSockets.size} sockets`,
        );
    }

    /**
     * The current status for a write response. Prefer a fresh HTTP read; fall
     * back to the last socket push if the sender is momentarily unreachable.
     */
    async function freshStatus(
        sender: Sender,
    ): Promise<OrchestratorStatus | undefined> {
        const { data, error } = await spec.status(sender);
        if (error || !data) return spec.stream.last();
        return data;
    }

    return {
        load,

        /** Minimal response for start/stop: just the affected row. */
        async oneRow(sender: Sender, slug: string): Promise<string> {
            const status = await freshStatus(sender);
            const exchange = cachedExchanges.find(
                (candidate) => candidate.slug === slug,
            );
            if (!status || !exchange) return "";
            const html = render(status, exchange);
            lastPushedRows.set(slug, html);
            return wrap(slug, html);
        },

        /** Minimal response for reconcile: one partial per changed row. */
        async changedRows(sender: Sender): Promise<string> {
            const status = await freshStatus(sender);
            return status ? changedRows(status).join("") : "";
        },

        async open(socket: BrowserSocket, clients: AppClients) {
            browserSockets.add(socket);
            if (!unsubscribeSender) {
                unsubscribeSender = spec.stream.subscribe(broadcast);
            }
            console.log(
                `${tag} browser connected (${browserSockets.size} sockets)`,
            );

            // A board can connect before this process ever rendered a page, so
            // the exchange list may be cold. Load it before rendering rows.
            if (cachedExchanges.length === 0) {
                try {
                    await loadExchangeList(clients.lister);
                } catch (error) {
                    console.error(
                        `${tag} initial exchange load failed: ${error instanceof Error ? error.message : String(error)}`,
                    );
                }
            }

            const status = spec.stream.last();
            if (!status || cachedExchanges.length === 0) {
                // The stream's snapshot will broadcast once it arrives.
                return;
            }

            lastPushedRows.clear();
            const payload = cachedExchanges
                .map((exchange) => {
                    const html = render(status, exchange);
                    lastPushedRows.set(exchange.slug, html);
                    return wrap(exchange.slug, html);
                })
                .join("");
            if (socket.readyState === 1) socket.send(payload);
        },

        close(socket: BrowserSocket) {
            browserSockets.delete(socket);
            console.log(
                `${tag} browser disconnected (${browserSockets.size} sockets)`,
            );
            if (browserSockets.size === 0 && unsubscribeSender) {
                unsubscribeSender();
                unsubscribeSender = null;
            }
        },
    };
}

const orderbookSpec: FeedSpec = {
    name: "workers",
    feed: ORDERBOOK_FEED,
    stream: orderbookStream,
    status: (sender) => sender.exchanges.get(),
    start: (sender, slug) => sender.exchanges({ slug }).start.post(),
    stop: (sender, slug) => sender.exchanges({ slug }).stop.post(),
    reconcile: (sender) => sender.reconcile.post(),
};

const tickerSpec: FeedSpec = {
    name: "tickers",
    feed: TICKER_FEED,
    stream: tickerStream,
    status: (sender) => sender.tickers.get(),
    start: (sender, slug) => sender.tickers({ slug }).start.post(),
    stop: (sender, slug) => sender.tickers({ slug }).stop.post(),
    reconcile: (sender) => sender.tickers.reconcile.post(),
};

const orderbooks = createWorkerFeed(orderbookSpec);
const tickers = createWorkerFeed(tickerSpec);

type WorkerFeedHandle = ReturnType<typeof createWorkerFeed>;

type Hx = {
    triggerEvent(events: Record<string, unknown>): unknown;
    reswap(swap: string): unknown;
};

function toast(hx: Hx, error: SenderCallError, ok: string, failed: string) {
    hx.triggerEvent({
        "make-toast": error
            ? { level: "error", message: senderErrorMessage(error, failed) }
            : { level: "success", message: ok },
    });
}

/**
 * Refresh, reconcile, start, stop and the live socket for one orchestrator,
 * mounted under `base` (`/workers` or `/workers/tickers`). Mutations are
 * fire-and-forget for the main swap (`none`): the response is the changed
 * row partials plus a toast.
 */
function feedRoutes(
    base: string,
    spec: FeedSpec,
    feed: WorkerFeedHandle,
    label: string,
) {
    return new Elysia({ name: `workers-feed-${spec.name}` })
        .use(htmx())
        .use(clientsPlugin)

        .get(`${base}/list`, async ({ hx, lister, sender }) => {
            if (!hx.isHTMX) return redirect("/workers");
            return (
                <WorkersResults
                    data={await feed.load({ lister, sender })}
                    feed={spec.feed}
                />
            );
        })

        .post(`${base}/reconcile`, async ({ hx, sender }) => {
            const { error } = await spec.reconcile(sender);
            toast(
                hx,
                error,
                `Reconciled ${label} from current metadata`,
                "Reconcile failed.",
            );
            hx.reswap("none");
            return feed.changedRows(sender);
        })

        .post(
            `${base}/:slug/start`,
            { params: slugParam },
            async ({ params, hx, sender }) => {
                const { error } = await spec.start(sender, params.slug);
                toast(
                    hx,
                    error,
                    `Started ${params.slug}`,
                    `Failed to start ${params.slug}.`,
                );
                hx.reswap("none");
                return feed.oneRow(sender, params.slug);
            },
        )

        .post(
            `${base}/:slug/stop`,
            { params: slugParam },
            async ({ params, hx, sender }) => {
                const { error } = await spec.stop(sender, params.slug);
                toast(
                    hx,
                    error,
                    `Stopped ${params.slug}`,
                    `Failed to stop ${params.slug}.`,
                );
                hx.reswap("none");
                return feed.oneRow(sender, params.slug);
            },
        )

        .ws(`${base}/ws`, {
            async open(ws) {
                await feed.open(ws as unknown as BrowserSocket, {
                    lister: ws.lister,
                    sender: ws.sender,
                });
            },
            close(ws) {
                feed.close(ws as unknown as BrowserSocket);
            },
        });
}

export const WorkersController = new Elysia({
    name: "workers",
    tags: ["workers"],
})
    .use(htmx())
    .use(clientsPlugin)

    .get("/workers", async ({ hx, lister, sender }) => {
        const [data, tickerData] = await Promise.all([
            orderbooks.load({ lister, sender }),
            tickers.load({ lister, sender }),
        ]);
        const page = <WorkersPage data={data} tickers={tickerData} />;

        if (!hx.isHTMX) {
            return (
                <BaseLayout title="Arbitrator - Workers" heading="Workers">
                    {page}
                </BaseLayout>
            );
        }
        return (
            <>
                <PageHeading heading="Workers" oob />
                <title>Workers</title>
                {page}
            </>
        );
    })

    // Ticker routes first: `/workers/tickers/list` must not be read as the
    // orderbook `/workers/:slug/...` family.
    .use(feedRoutes("/workers/tickers", tickerSpec, tickers, "ticker workers"))
    .use(feedRoutes("/workers", orderbookSpec, orderbooks, "workers"));
