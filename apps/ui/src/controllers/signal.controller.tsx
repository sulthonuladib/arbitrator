import type {
    ExchangeSelect,
    OpportunitySignal,
} from "@arbitrator/lister/types";
import { lister } from "@arbitrator/sdk";
import { Elysia, t } from "elysia";
import type { Static } from "typebox";
import { Value } from "typebox/value";

import { BaseLayout } from "../helpers/BaseLayout";
import { htmx } from "../plugins/htmx";
import { apiErrorMessage, toStringArray } from "../utils";
import { PageHeading } from "../views/components/PageHeading";
import { SignalCard } from "../views/components/SignalCard";
import {
    SIGNAL_ROUTES,
    SignalBoard,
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

async function loadSignals(
    orderBy: OrderBy,
    routes: SignalRoute[],
): Promise<SignalsData> {
    const { data, error } = await lister.opportunity.get({
        query: {
            orderBy,
            order: "desc",
            limit: SIGNAL_LIMIT,
            // Eden drops undefined query values; an empty array adds nothing.
            route: routes,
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

async function loadExchanges(): Promise<ExchangeSelect[]> {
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

/** What a room needs from a browser socket. */
type Sendable = {
    id: string;
    readyState: number;
    send(data: string): void;
};

/** The route filter as a query param or a client message carries it. */
const RouteFilterSchema = t.Union([t.String(), t.Array(t.Unknown())]);

const FilterMessageSchema = t.Object({
    orderBy: t.Optional(t.Unknown()),
    route: t.Optional(RouteFilterSchema),
});

type Room = {
    orderBy: OrderBy;
    routes: SignalRoute[];
    sockets: Set<Sendable>;
    signals: OpportunitySignal[];
    /** Last payload sent for each card, keyed by its DOM id. */
    cards: Map<string, string>;
    /** Whether any board has been sent for this room yet. */
    rendered: boolean;
    busy: boolean;
};

const rooms = new Map<string, Room>();

/** Which channel each connected socket currently subscribes to. */
const subscriptions = new Map<string, string>();

function roomKey(orderBy: OrderBy, routes: SignalRoute[]): string {
    return `${orderBy}|${routes.length === 0 ? "*" : routes.join(",")}`;
}

const isRouteName = (item: unknown): item is string => typeof item === "string";

function normalizeRoutes(
    value: Static<typeof RouteFilterSchema> | undefined,
): SignalRoute[] {
    const values = Array.isArray(value)
        ? value.filter(isRouteName)
        : value === undefined
          ? []
          : [value];

    // Empty means "no filter": subscribe to the all-routes channel. Selecting
    // all four checkboxes is the same channel, so canonicalise it to `[]`.
    const routes = parseRoutes(values);

    return routes.length === SIGNAL_ROUTES.length ? [] : routes;
}

function cardId(signal: OpportunitySignal): string {
    return `signal-card-${signal.cmcId}-${signal.buyExchange.id}-${signal.sellExchange.id}`;
}

function renderCard(signal: OpportunitySignal): string {
    return String(<SignalCard signal={signal} />);
}

function fullBoard(room: Room): string {
    return `<hx-partial hx-target="#signal-board" hx-swap="innerHTML">${String(
        <SignalBoard
            data={{ ok: true, signals: room.signals }}
            filtered={room.routes.length > 0}
        />,
    )}</hx-partial>`;
}

function diffCards(
    previous: Map<string, string>,
    next: Map<string, string>,
): string[] {
    const tasks: string[] = [];

    for (const [id, html] of next) {
        const before = previous.get(id);

        if (before === undefined) {
            tasks.push(
                `<hx-partial hx-target="#signal-list" hx-swap="beforeend">${html}</hx-partial>`,
            );
        } else if (before !== html) {
            tasks.push(
                `<hx-partial hx-target="#${id}" hx-swap="outerMorph">${html}</hx-partial>`,
            );
        }
    }

    for (const id of previous.keys()) {
        if (!next.has(id)) {
            tasks.push(
                `<hx-partial hx-target="#${id}" hx-swap="delete"></hx-partial>`,
            );
        }
    }

    return tasks;
}

function sendFullBoard(room: Room) {
    const payload = fullBoard(room);

    for (const ws of room.sockets) {
        if (ws.readyState === 1) ws.send(payload);
    }
}

async function refreshRoom(room: Room) {
    if (room.busy || room.sockets.size === 0) return;
    room.busy = true;

    try {
        const data = await loadSignals(room.orderBy, room.routes);

        // Keep the last good board on a transient error rather than blanking it.
        if (!data.ok) return;

        const { signals } = data;

        const cards = new Map(
            signals.map((signal) => [cardId(signal), renderCard(signal)]),
        );

        const tasks = diffCards(room.cards, cards);

        const membershipFlipped =
            (cards.size === 0) !== (room.cards.size === 0);

        room.signals = signals;
        room.cards = cards;

        if (!room.rendered || membershipFlipped) {
            sendFullBoard(room);
        } else if (tasks.length > 0) {
            const payload = tasks.join("");

            for (const ws of room.sockets) {
                if (ws.readyState === 1) ws.send(payload);
            }
        }

        room.rendered = true;
    } finally {
        room.busy = false;
    }
}

function joinRoom(ws: Sendable, orderBy: OrderBy, routes: SignalRoute[]): void {
    const key = roomKey(orderBy, routes);
    const currentKey = subscriptions.get(ws.id);

    if (currentKey === key) return;

    if (currentKey) {
        const oldRoom = rooms.get(currentKey);

        if (oldRoom) {
            oldRoom.sockets.delete(ws);

            if (oldRoom.sockets.size === 0) rooms.delete(currentKey);
        }
    }

    let room = rooms.get(key);

    if (!room) {
        room = {
            orderBy,
            routes,
            sockets: new Set(),
            signals: [],
            cards: new Map(),
            rendered: false,
            busy: false,
        };
        rooms.set(key, room);
    }

    room.sockets.add(ws);
    subscriptions.set(ws.id, key);
    startTimer();

    if (room.rendered) {
        if (ws.readyState === 1) ws.send(fullBoard(room));
    } else {
        void refreshRoom(room);
    }
}

let timer: ReturnType<typeof setInterval> | null = null;

function broadcast() {
    for (const room of rooms.values()) {
        if (room.sockets.size > 0) void refreshRoom(room);
    }
}

/** Run one shared interval only while at least one socket is subscribed. */
function startTimer() {
    if (timer) return;
    timer = setInterval(broadcast, 500);
    broadcast();
}

function stopTimer() {
    if (timer && subscriptions.size === 0) {
        clearInterval(timer);
        timer = null;
    }
}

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
            loadSignals(filters.orderBy, normalizeRoutes(filters.routes)),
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

    .ws("/signals/ws", {
        query: streamQuerySchema,
        open(ws) {
            const socket: Sendable = ws;
            joinRoom(socket, ws.query.orderBy, normalizeRoutes(ws.query.route));
        },
        message(ws, message) {
            const key = subscriptions.get(ws.id);
            const room = key ? rooms.get(key) : undefined;

            if (!room) return;

            if (!Value.Check(FilterMessageSchema, message)) return;
            const payload = message;

            const orderBy =
                payload.orderBy === "profitPercentage" ||
                payload.orderBy === "profitVolume"
                    ? payload.orderBy
                    : room.orderBy;

            const routes = normalizeRoutes(payload.route);

            if (roomKey(orderBy, routes) === key) return;
            const socket: Sendable = ws;
            joinRoom(socket, orderBy, routes);
        },
        close(ws) {
            const key = subscriptions.get(ws.id);

            if (key) {
                const room = rooms.get(key);

                if (room) {
                    const socket: Sendable = ws;
                    room.sockets.delete(socket);

                    if (room.sockets.size === 0) rooms.delete(key);
                }
            }

            subscriptions.delete(ws.id);
            stopTimer();
        },
    });
