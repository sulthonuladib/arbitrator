import type { PriceGapSignal } from "@arbitrator/lister/types";
import { lister } from "@arbitrator/sdk";
import { Elysia, t } from "elysia";

import { BaseLayout } from "../helpers/BaseLayout";
import { createLiveBoard, type Sendable } from "../live-board";
import { htmx } from "../plugins/htmx";
import { apiErrorMessage, toStringArray } from "../utils";
import {
    makerCardId,
    MakerSignalCard,
} from "../views/components/MakerSignalCard";
import { PageHeading } from "../views/components/PageHeading";
import {
    MakerSignalBoard,
    MakerSignalPage,
    maxAgeMs,
    parseMaxAge,
    type MakerSignalQuery,
    type MakerSignalsData,
    type MaxAge,
} from "../views/pages/MakerSignalPage";
import {
    channelRoutes,
    parseRoutes,
    type SignalRoute,
} from "../views/pages/SignalPage";
import { loadExchanges } from "./signal.controller";

/** Same cap as `/signals`: every channel returns at most this many legs. */
export const MAKER_SIGNAL_LIMIT = 60;

/** `maxAge` and `route` are validated leniently (`parseMaxAge`/`parseRoutes`). */
const makerQuerySchema = t.Object({
    maxAge: t.Optional(t.String()),
    hide: t.Optional(t.Union([t.String(), t.Array(t.String())])),
    route: t.Optional(t.Union([t.String(), t.Array(t.String())])),
});

const streamQuerySchema = t.Object({
    maxAge: t.Optional(t.String()),
    route: t.Optional(t.Union([t.String(), t.Array(t.String())])),
});

type Channel = {
    maxAge: MaxAge;
    /** Canonical: empty means every route. */
    routes: SignalRoute[];
};

/** Channel identity: `5m|*` for all routes, `5m|idr-usdt,idr-idr` filtered. */
export function makerChannelKey({ maxAge, routes }: Channel): string {
    return `${maxAge}|${routes.length === 0 ? "*" : routes.join(",")}`;
}

/**
 * One channel: the top legs by gap for the selected routes and freshness
 * window. The lister filters route and age before its limit.
 */
async function loadMakerSignals({
    maxAge,
    routes,
}: Channel): Promise<MakerSignalsData> {
    const { data, error } = await lister["price-gap"].get({
        query: {
            order: "desc",
            limit: MAKER_SIGNAL_LIMIT,
            maxAgeMs: maxAgeMs(maxAge),
            ...(routes.length > 0 ? { route: routes } : {}),
        },
    });

    if (error || !data) {
        return {
            ok: false,
            message: apiErrorMessage(error) ?? "Unable to load maker signals.",
        };
    }
    return { ok: true, signals: data.slice(0, MAKER_SIGNAL_LIMIT) };
}

const board = createLiveBoard<Channel, PriceGapSignal>({
    key: makerChannelKey,
    load: async (channel) => {
        const data = await loadMakerSignals(channel);
        return data.ok ? { ok: true, rows: data.signals } : data;
    },
    cardId: makerCardId,
    renderCard: (signal) => String(<MakerSignalCard signal={signal} />),
    renderBoard: (signals, { routes }) =>
        String(
            <MakerSignalBoard
                data={{ ok: true, signals }}
                filtered={routes.length > 0}
            />,
        ),
    boardTarget: "#maker-board",
    listTarget: "#maker-list",
});

export const MakerSignalController = new Elysia({
    name: "maker-signal",
    tags: ["signals"],
})
    .use(htmx())

    .get(
        "/maker-signals",
        { query: makerQuerySchema },
        async ({ query, hx }) => {
            const filters: MakerSignalQuery = {
                maxAge: parseMaxAge(query.maxAge),
                hide: toStringArray(query.hide),
                routes: parseRoutes(toStringArray(query.route)),
            };

            const [data, exchanges] = await Promise.all([
                loadMakerSignals({
                    maxAge: filters.maxAge,
                    routes: channelRoutes(filters.routes),
                }),
                loadExchanges(),
            ]);

            const page = (
                <MakerSignalPage
                    query={filters}
                    data={data}
                    exchanges={exchanges}
                />
            );

            if (!hx.isHTMX) {
                return (
                    <BaseLayout
                        title="Arbitrator - Maker signals"
                        heading="Maker signals"
                    >
                        {page}
                    </BaseLayout>
                );
            }
            return (
                <>
                    <PageHeading heading="Maker signals" oob />
                    <title>Maker signals</title>
                    {page}
                </>
            );
        },
    )

    /**
     * One socket, one channel (`maxAge|routes`). The controls send
     * `{ maxAge, route[] }` on change and on reconnect; a different key moves
     * the socket to that room and resends its full board.
     */
    .ws("/maker-signals/ws", {
        query: streamQuerySchema,
        open(ws) {
            board.join(ws as unknown as Sendable, {
                maxAge: parseMaxAge(ws.query.maxAge),
                routes: channelRoutes(ws.query.route),
            });
        },
        message(ws, message) {
            const current = board.current(ws);
            if (!current) return;

            const payload = message as {
                maxAge?: unknown;
                route?: unknown;
            } | null;
            if (!payload || typeof payload !== "object") return;

            board.join(ws as unknown as Sendable, {
                maxAge:
                    payload.maxAge === undefined
                        ? current.maxAge
                        : parseMaxAge(payload.maxAge),
                routes: channelRoutes(payload.route),
            });
        },
        close(ws) {
            board.leave(ws as unknown as Sendable);
        },
    });
