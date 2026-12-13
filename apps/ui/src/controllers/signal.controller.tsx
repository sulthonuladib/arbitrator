import type {
    ExchangeSelect,
    OpportunitySignal,
} from "@arbitrator/lister/types";
import { lister } from "@arbitrator/sdk";
import { Elysia, t } from "elysia";

import { BaseLayout } from "../helpers/BaseLayout";
import { createLiveBoard, type Sendable } from "../live-board";
import { htmx } from "../plugins/htmx";
import { apiErrorMessage, toStringArray } from "../utils";
import { PageHeading } from "../views/components/PageHeading";
import { SignalCard } from "../views/components/SignalCard";
import {
    SignalBoard,
    channelRoutes,
    SignalPage,
    parseRoutes,
    type SignalQuery,
    type SignalRoute,
    type SignalsData,
} from "../views/pages/SignalPage";

const ORDER_BY_VALUES = ["profitPercentage", "profitVolume"] as const;
type OrderBy = (typeof ORDER_BY_VALUES)[number];

/** The board never shows more than this many rows, filtered or not. */
const SIGNAL_LIMIT = 60;

/** `orderBy` picks the stream; it defaults to the profit-percentage board. */
const orderBySchema = t.Union(
    [t.Literal("profitPercentage"), t.Literal("profitVolume")],
    { default: "profitPercentage" },
);

/**
 * `hide` arrives as a repeated query param (`hide=a&hide=b`), a single value, or
 * nothing. The handler normalises all three to a string array with
 * `toStringArray`.
 */
const signalQuerySchema = t.Object({
    orderBy: orderBySchema,
    hide: t.Optional(t.Union([t.String(), t.Array(t.String())])),
    /** Route keys are validated leniently in `parseRoutes`, not by TypeBox. */
    route: t.Optional(t.Union([t.String(), t.Array(t.String())])),
});

/** The same `orderBy`/`route` pair, but for the socket's subscription query. */
const streamQuerySchema = t.Object({
    orderBy: orderBySchema,
    route: t.Optional(t.Union([t.String(), t.Array(t.String())])),
});

/**
 * One channel's worth of signals: the top `SIGNAL_LIMIT` rows of the selected
 * routes. The lister applies the route filter before the limit, so route A
 * still gets its own top 60 instead of whatever is left of a global top 60.
 */
async function loadSignals(
    orderBy: OrderBy,
    routes: SignalRoute[],
): Promise<SignalsData> {
    const { data, error } = await lister.opportunity.get({
        query: {
            orderBy,
            order: "desc",
            limit: SIGNAL_LIMIT,
            ...(routes.length > 0 ? { route: routes } : {}),
        },
    });

    if (error || !data) {
        return {
            ok: false,
            message: apiErrorMessage(error) ?? "Unable to load signals.",
        };
    }

    return { ok: true, signals: data.slice(0, SIGNAL_LIMIT) };
}

/** Every exchange, for the boards' hide filter. Empty on error. */
export async function loadExchanges(): Promise<ExchangeSelect[]> {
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
    if (error || !data) return [];
    return data.data;
}

type Channel = {
    orderBy: OrderBy;
    /** Canonical: empty means every route, otherwise the selected subset. */
    routes: SignalRoute[];
};

function cardId(signal: OpportunitySignal): string {
    return `signal-card-${signal.cmcId}-${signal.buyExchange.id}-${signal.sellExchange.id}`;
}

/**
 * One room per channel. `[]` (all routes) is its own channel (`orderBy|*`); a
 * filtered selection is a different channel (`orderBy|idr-usdt,...`), so
 * switching filters unsubscribes the old one and subscribes the new one.
 */
const board = createLiveBoard<Channel, OpportunitySignal>({
    key: ({ orderBy, routes }) =>
        `${orderBy}|${routes.length === 0 ? "*" : routes.join(",")}`,
    load: async ({ orderBy, routes }) => {
        const data = await loadSignals(orderBy, routes);
        return data.ok ? { ok: true, rows: data.signals } : data;
    },
    cardId,
    renderCard: (signal) => String(<SignalCard signal={signal} />),
    renderBoard: (signals, { routes }) =>
        String(
            <SignalBoard
                data={{ ok: true, signals }}
                filtered={routes.length > 0}
            />,
        ),
    boardTarget: "#signal-board",
    listTarget: "#signal-list",
});

export const SignalController = new Elysia({
    name: "signal",
    tags: ["signals"],
})
    .use(htmx())

    .get("/signals", { query: signalQuerySchema }, async ({ query, hx }) => {
        // `hide` is a repeated query param, a single value, or nothing.
        const filters: SignalQuery = {
            orderBy: query.orderBy,
            hide: toStringArray(query.hide),
            routes: parseRoutes(toStringArray(query.route)),
        };

        const [data, exchanges] = await Promise.all([
            loadSignals(filters.orderBy, channelRoutes(filters.routes)),
            loadExchanges(),
        ]);

        if (!hx.isHTMX) {
            return (
                <BaseLayout title="Arbitrator - Signals" heading="Signals">
                    <SignalPage
                        query={filters}
                        data={data}
                        exchanges={exchanges}
                    />
                </BaseLayout>
            );
        }
        return (
            <>
                <PageHeading heading="Signals" oob />
                <title>Signals</title>
                <SignalPage query={filters} data={data} exchanges={exchanges} />
            </>
        );
    })

    /**
     * One WebSocket, one channel per socket. The all-routes channel is
     * `orderBy|*`; a filtered selection is `orderBy|idr-usdt,...`. Changing the
     * filter unsubscribes the old channel and subscribes the new one, so the
     * board is always a single list of at most 60 rows.
     */
    .ws("/signals/ws", {
        query: streamQuerySchema,
        open(ws) {
            board.join(ws as unknown as Sendable, {
                orderBy: ws.query.orderBy,
                routes: channelRoutes(ws.query.route),
            });
        },
        message(ws, message) {
            const current = board.current(ws);
            if (!current) return;

            const payload = message as {
                orderBy?: unknown;
                route?: unknown;
            } | null;
            if (!payload || typeof payload !== "object") return;

            const orderBy =
                payload.orderBy === "profitPercentage" ||
                payload.orderBy === "profitVolume"
                    ? payload.orderBy
                    : current.orderBy;
            board.join(ws as unknown as Sendable, {
                orderBy,
                routes: channelRoutes(payload.route),
            });
        },
        close(ws) {
            board.leave(ws as unknown as Sendable);
        },
    });
