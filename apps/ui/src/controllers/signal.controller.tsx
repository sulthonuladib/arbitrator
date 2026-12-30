import type {
    ExchangeSelect,
    OpportunitySignal,
    OpportunityVolumeSignal,
} from "@arbitrator/lister/types";
import { lister } from "@arbitrator/sdk";
import { Elysia, t } from "elysia";
import { Value } from "typebox/value";

import { BaseLayout } from "../helpers/BaseLayout";
import { htmx } from "../plugins/htmx";
import { apiErrorMessage } from "../utils";
import { roundAge, roundPrice, roundRatio } from "../utils/format";
import { PageHeading } from "../views/components/PageHeading";
import { PageToolbar } from "../views/components/PageToolbar";
import { SignalToolbar } from "../views/components/SignalToolbar";
import {
    changedMetrics,
    type DiffFrame,
    type Frame,
    isSameCard,
    type Signal,
    type SignalCoin,
    type SignalExchange,
    signalId,
    type Subscribe,
    SubscribeSchema,
} from "../views/pages/signal-frames";
import {
    channelOf,
    parseMinimumProfit,
    parsePanes,
    parseVolume,
    routeFilter,
    type SignalQuery,
} from "../views/pages/signal-panes";
import { SignalPage } from "../views/pages/SignalPage";

/** The board never shows more than this many rows, filtered or not. */
const SIGNAL_LIMIT = 60;

/** How often open pages get new numbers. */
const REFRESH_INTERVAL = 1000;

/**
 * The first list's filters. Further ones repeat them with a number (`route2`,
 * `hide2`, …), which `parsePanes` reads from the URL, as leniently as the rest.
 * No query at all opens `DEFAULT_PANES`, so nothing here may have a default.
 */
const signalQuerySchema = t.Object({
    orderBy: t.Optional(t.String()),
    hide: t.Optional(t.Union([t.String(), t.Array(t.String())])),
    /** Route keys are validated leniently in `parseRoutes`, not by TypeBox. */
    route: t.Optional(t.Union([t.String(), t.Array(t.String())])),
    volume: t.Optional(t.String()),
    /** The least a trade may earn, in Rupiah. */
    min: t.Optional(t.String()),
    /** How many lists to show side by side, up to four. */
    panes: t.Optional(t.String()),
});

/** The coins that a set of signals names, by CMC ID. */
type Coins = Map<number, SignalCoin>;

type LoadedSignals =
    | { ok: true; signals: Signal[]; coins: Coins }
    | { ok: false; message: string };

/** Only what a card shows, to the digits it shows: the rest is just traffic. */
const toSignal = (
    signal: OpportunitySignal | OpportunityVolumeSignal,
    now: number,
): Signal => ({
    cmcId: signal.cmcId,
    buyExchangeId: signal.buyExchangeId,
    sellExchangeId: signal.sellExchangeId,
    buyExchangeSymbol: signal.buyExchangeSymbol,
    sellExchangeSymbol: signal.sellExchangeSymbol,
    buyPrice: roundPrice(signal.buyPrice),
    sellPrice: roundPrice(signal.sellPrice),
    // Rupiah, which has no smaller unit in use.
    buyVolume: Math.round(signal.buyVolume),
    sellVolume: Math.round(signal.sellVolume),
    profitPercentage: roundRatio(signal.profitPercentage),
    profitVolume: Math.round(signal.profitVolume),
    openFor:
        "openedAt" in signal ? roundAge((now - signal.openedAt) / 1000) : null,
});

const toCoin = ({ id, cmcId, name, symbol }: SignalCoin): SignalCoin => ({
    id,
    cmcId,
    name,
    symbol,
});

const toExchange = ({
    id,
    name,
    slug,
    logo,
    baseCurrency,
}: ExchangeSelect): SignalExchange => ({ id, name, slug, logo, baseCurrency });

/** The old search, at the minimum volume from the settings. */
async function loadOldSignals({ orderBy, routes, minimumProfit }: SignalQuery) {
    return await lister.opportunity.get({
        query: {
            orderBy,
            order: "desc",
            limit: SIGNAL_LIMIT,
            minimumProfit,
            // Eden drops undefined query values; an empty array adds nothing.
            route: routes,
        },
    });
}

/** Each route at its best volume; nothing while the engine is not running. */
async function loadBestSignals({
    orderBy,
    routes,
    minimumProfit,
}: SignalQuery) {
    const { data, error } = await lister.opportunity.volume.get({
        query: {
            volume: "best",
            orderBy,
            limit: SIGNAL_LIMIT,
            minimumProfit,
            route: routes,
        },
    });

    return { data: data?.signals ?? null, error };
}

async function loadSignals(query: SignalQuery): Promise<LoadedSignals> {
    const { data, error } =
        query.volume === "old"
            ? await loadOldSignals(query)
            : await loadBestSignals(query);

    if (error || !data) {
        return {
            ok: false,
            message: apiErrorMessage(error) ?? "Unable to load signals.",
        };
    }

    const signals = data.slice(0, SIGNAL_LIMIT);
    const now = Date.now();

    return {
        ok: true,
        signals: signals.map((signal) => toSignal(signal, now)),
        coins: new Map(signals.map(({ coin }) => [coin.cmcId, toCoin(coin)])),
    };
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

/** A page's socket, and what it has been told. */
type Client = {
    socket: Sendable;
    /** The channels it follows: one per list on its page. */
    channels: Set<string>;
    /** By CMC ID. The page keeps them, so each coin is only sent once. */
    knownCoins: Set<number>;
};

/** By socket id: Elysia hands every event its own wrapper of a socket. */
const clients = new Map<string, Client>();

/** What a room's clients were last sent. */
type Board = {
    /** By `signalId`. */
    signals: Map<string, Signal>;
    coins: Coins;
};

/** One channel (`channelOf`), and the clients with a list on it. */
type Room = {
    channel: string;
    query: SignalQuery;
    clients: Set<Client>;
    /** Null before the first load. */
    board: Board | null;
    busy: boolean;
};

const rooms = new Map<string, Room>();

/** Send a frame with the coins of its `signals` that are new to the client. */
function send(client: Client, frame: Frame, signals: Signal[], coins: Coins) {
    if (client.socket.readyState !== 1) return;

    const unknown = new Map<number, SignalCoin>();

    for (const { cmcId } of signals) {
        const coin = coins.get(cmcId);

        if (coin && !client.knownCoins.has(cmcId)) unknown.set(cmcId, coin);
    }

    for (const cmcId of unknown.keys()) client.knownCoins.add(cmcId);

    client.socket.send(
        JSON.stringify({
            ...frame,
            coins: [...unknown.values()],
        } satisfies Frame),
    );
}

function sendBoard(client: Client, channel: string, board: Board) {
    const signals = [...board.signals.values()];

    send(
        client,
        { type: "full", channel, coins: [], signals },
        signals,
        board.coins,
    );
}

function diffFrame(
    channel: string,
    previous: Board["signals"],
    next: Board["signals"],
): DiffFrame {
    const diff: DiffFrame = {
        type: "diff",
        channel,
        coins: [],
        added: [],
        updated: [],
        removed: previous
            .keys()
            .filter((id) => !next.has(id))
            .toArray(),
    };

    for (const [id, signal] of next) {
        const before = previous.get(id);

        if (!before || !isSameCard(before, signal)) {
            diff.added.push(signal);
            continue;
        }

        const changed = changedMetrics(before, signal);

        if (changed) diff.updated.push({ id, ...changed });
    }

    return diff;
}

async function refreshRoom(room: Room) {
    if (room.busy || room.clients.size === 0) return;
    room.busy = true;

    try {
        const data = await loadSignals(room.query);

        // Keep the last good board on a transient error rather than blanking it.
        if (!data.ok) return;

        const previous = room.board;

        const board: Board = {
            signals: new Map(
                data.signals.map((signal) => [signalId(signal), signal]),
            ),
            coins: data.coins,
        };

        room.board = board;

        if (!previous) {
            for (const client of room.clients)
                sendBoard(client, room.channel, board);

            return;
        }

        const diff = diffFrame(room.channel, previous.signals, board.signals);

        if (diff.added.length + diff.updated.length + diff.removed.length === 0)
            return;

        for (const client of room.clients)
            send(client, diff, diff.added, board.coins);
    } finally {
        room.busy = false;
    }
}

function joinRoom(client: Client, query: SignalQuery) {
    const channel = channelOf(query);
    let room = rooms.get(channel);

    if (!room) {
        room = {
            channel,
            query,
            clients: new Set(),
            board: null,
            busy: false,
        };
        rooms.set(channel, room);
    }

    room.clients.add(client);

    if (room.board) sendBoard(client, channel, room.board);
    else void refreshRoom(room);
}

function leaveRoom(client: Client, channel: string) {
    const room = rooms.get(channel);

    if (!room) return;

    room.clients.delete(client);

    if (room.clients.size === 0) rooms.delete(channel);
}

function clientOf(socket: Sendable): Client {
    let client = clients.get(socket.id);

    if (!client) {
        client = { socket, channels: new Set(), knownCoins: new Set() };
        clients.set(socket.id, client);
    }

    return client;
}

/** Follow exactly these lists; ones the client already follows stay as is. */
function subscribe(client: Client, lists: Subscribe["lists"]) {
    const current = client.channels;

    const wanted = new Map(
        lists.map(({ orderBy, routes, volume, minimumProfit }) => {
            const query: SignalQuery = {
                orderBy,
                routes: routeFilter(routes),
                volume: parseVolume(volume),
                minimumProfit: parseMinimumProfit(String(minimumProfit)),
            };

            return [channelOf(query), query];
        }),
    );

    client.channels = new Set(wanted.keys());

    for (const channel of current) {
        if (!wanted.has(channel)) leaveRoom(client, channel);
    }

    for (const [channel, query] of wanted) {
        if (!current.has(channel)) joinRoom(client, query);
    }

    syncTimer();
}

let timer: ReturnType<typeof setInterval> | null = null;

function refreshRooms() {
    for (const room of rooms.values()) void refreshRoom(room);
}

/** Run one shared interval only while at least one list is followed. */
function syncTimer() {
    if (rooms.size > 0) {
        timer ??= setInterval(refreshRooms, REFRESH_INTERVAL);
    } else if (timer) {
        clearInterval(timer);
        timer = null;
    }
}

export const SignalController = new Elysia({
    name: "signal",
    tags: ["signals"],
})
    .use(htmx())

    .get("/signals", { query: signalQuerySchema }, async ({ request, hx }) => {
        const panes = parsePanes(new URL(request.url).searchParams);

        const [boards, exchanges] = await Promise.all([
            Promise.all(panes.map(loadSignals)),
            loadExchanges(),
        ]);

        const toolbar = <SignalToolbar panes={panes} exchanges={exchanges} />;

        const coins = new Map(
            boards.flatMap((board) => (board.ok ? [...board.coins] : [])),
        );

        const page = (
            <SignalPage
                panes={panes}
                boards={boards}
                catalog={{
                    exchanges: exchanges.map(toExchange),
                    coins: [...coins.values()],
                }}
            />
        );

        if (!hx.isHTMX) {
            return (
                <BaseLayout
                    title="Arbitrator - Signals"
                    heading="Signals"
                    toolbar={toolbar}
                    fillScreen={panes.length > 1}
                >
                    {page}
                </BaseLayout>
            );
        }

        return (
            <>
                <PageHeading heading="Signals" oob />
                <title>Arbitrator - Signals</title>
                <PageToolbar oob>{toolbar}</PageToolbar>
                {page}
            </>
        );
    })

    /** For a page that meets an exchange added after it was opened. */
    .get("/signals/exchanges", async () =>
        (await loadExchanges()).map(toExchange),
    )

    /** One socket per page: it names its lists and gets their signals. */
    .ws("/signals/ws", {
        message(ws, message) {
            if (!Value.Check(SubscribeSchema, message)) return;
            subscribe(clientOf(ws), message.lists);
        },
        close(ws) {
            subscribe(clientOf(ws), []);
            clients.delete(ws.id);
        },
    });
