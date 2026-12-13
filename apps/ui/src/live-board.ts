/**
 * Server half of a live card board (`/signals`, `/maker-signals`).
 *
 * Every browser socket subscribes to one **channel** (a set of query params,
 * e.g. `orderBy` + routes). Sockets on the same channel share a room: one
 * fetch per tick, one rendered board, one diff. The diff is per card: a new
 * card is appended to the list, a changed card is morphed in place, a vanished
 * card is deleted, and an unchanged card never touches the wire. The whole
 * board is only resent on the first render and when membership flips between
 * empty and non-empty, where a per-card swap would leave a stale grid or a
 * stale empty state behind.
 *
 * Rooms live only while they have sockets; the shared tick runs only while any
 * socket is subscribed.
 */

export type Sendable = {
    id: string;
    readyState: number;
    send(data: unknown): unknown;
};

export type BoardLoad<Row> =
    | { ok: true; rows: Row[] }
    | { ok: false; message: string };

export type LiveBoardOptions<Params, Row> = {
    /** Channel identity: equal keys share a room. */
    key(params: Params): string;
    load(params: Params): Promise<BoardLoad<Row>>;
    /** DOM id of a card; also its diff key. */
    cardId(row: Row): string;
    renderCard(row: Row): string;
    /** Inner HTML of the board container for a full resend. */
    renderBoard(rows: Row[], params: Params): string;
    /** Selector of the stable board wrapper (`#signal-board`). */
    boardTarget: string;
    /** Selector of the card grid inside it (`#signal-list`). */
    listTarget: string;
    intervalMs?: number;
};

type Room<Params, Row> = {
    params: Params;
    sockets: Set<Sendable>;
    rows: Row[];
    /** Last payload sent for each card, keyed by its DOM id. */
    cards: Map<string, string>;
    /** Whether any board has been sent for this room yet. */
    rendered: boolean;
    busy: boolean;
};

/**
 * Per-card patch between two renders: append new cards to `listTarget`, morph
 * changed ones, delete vanished ones.
 */
export function diffCards(
    previous: Map<string, string>,
    next: Map<string, string>,
    listTarget: string,
): string[] {
    const tasks: string[] = [];

    for (const [id, html] of next) {
        const before = previous.get(id);
        if (before === undefined) {
            tasks.push(
                `<hx-partial hx-target="${listTarget}" hx-swap="beforeend">${html}</hx-partial>`,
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

export function createLiveBoard<Params, Row>(
    options: LiveBoardOptions<Params, Row>,
) {
    const rooms = new Map<string, Room<Params, Row>>();
    /** Which channel each connected socket currently subscribes to. */
    const subscriptions = new Map<string, string>();
    const intervalMs = options.intervalMs ?? 500;
    let timer: ReturnType<typeof setInterval> | null = null;

    function fullBoard(room: Room<Params, Row>): string {
        return `<hx-partial hx-target="${options.boardTarget}" hx-swap="innerHTML">${options.renderBoard(
            room.rows,
            room.params,
        )}</hx-partial>`;
    }

    function send(room: Room<Params, Row>, payload: string) {
        for (const ws of room.sockets) {
            if (ws.readyState === 1) ws.send(payload);
        }
    }

    /**
     * Fetch the room's channel, diff it against the cards last sent, and fan
     * the update out to its sockets.
     */
    async function refreshRoom(room: Room<Params, Row>) {
        if (room.busy || room.sockets.size === 0) return;
        room.busy = true;

        try {
            const data = await options.load(room.params);
            // Keep the last good board on a transient error rather than
            // blanking it.
            if (!data.ok) return;

            const cards = new Map(
                data.rows.map((row) => [
                    options.cardId(row),
                    options.renderCard(row),
                ]),
            );
            const tasks = diffCards(room.cards, cards, options.listTarget);
            const membershipFlipped =
                (cards.size === 0) !== (room.cards.size === 0);

            room.rows = data.rows;
            room.cards = cards;

            if (!room.rendered || membershipFlipped) {
                send(room, fullBoard(room));
            } else if (tasks.length > 0) {
                send(room, tasks.join(""));
            }

            room.rendered = true;
        } finally {
            room.busy = false;
        }
    }

    function tick() {
        for (const room of rooms.values()) {
            if (room.sockets.size > 0) void refreshRoom(room);
        }
    }

    function startTimer() {
        if (timer) return;
        timer = setInterval(tick, intervalMs);
        tick();
    }

    function stopTimer() {
        if (timer && subscriptions.size === 0) {
            clearInterval(timer);
            timer = null;
        }
    }

    function detach(ws: Sendable, key: string) {
        const room = rooms.get(key);
        if (!room) return;
        room.sockets.delete(ws);
        if (room.sockets.size === 0) rooms.delete(key);
    }

    return {
        /**
         * Move a socket to a channel. The old room loses the socket (and is
         * dropped when empty); a rendered new room sends its board at once,
         * otherwise the first fetch does. Joining the current channel is a
         * no-op.
         */
        join(ws: Sendable, params: Params): void {
            const key = options.key(params);
            const currentKey = subscriptions.get(ws.id);
            if (currentKey === key) return;
            if (currentKey) detach(ws, currentKey);

            let room = rooms.get(key);
            if (!room) {
                room = {
                    params,
                    sockets: new Set(),
                    rows: [],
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
        },

        leave(ws: Sendable): void {
            const key = subscriptions.get(ws.id);
            if (key) detach(ws, key);
            subscriptions.delete(ws.id);
            stopTimer();
        },

        /** The channel a socket is on, if any. */
        current(ws: Pick<Sendable, "id">): Params | undefined {
            const key = subscriptions.get(ws.id);
            return key ? rooms.get(key)?.params : undefined;
        },

        key: options.key,
    };
}
