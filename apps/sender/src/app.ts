import {
    orchestratorStatusSchema,
    senderMessageSchema,
    senderStartResponseSchema,
    senderStopResponseSchema,
    workerStatusSchema,
} from "@arbitrator/contracts";
import { openapi } from "@elysia/openapi";
import { Elysia } from "elysia";
import { websocket } from "elysia/websocket";
import { Type as t } from "typebox";

import {
    createOrchestrator,
    createTickerOrchestrator,
} from "./orchestrator/bootstrap";
import type { Orchestrator } from "./orchestrator/service";
import { eventsPlugin } from "./plugins/events";
import { listerClient, listerPlugin } from "./plugins/lister";
import {
    orchestratorPlugin,
    tickerOrchestratorPlugin,
} from "./plugins/orchestrator";

type SenderSocket = { send(data: string | unknown): unknown };

const slugParams = t.Object({ slug: t.String({ minLength: 1 }) });

const workersResponseSchema = t.Object({
    workers: t.Array(workerStatusSchema),
});

/** One sender WS subscriber per connected UI. Unsubscribed on close. */
const statusSubscribers = new Map<SenderSocket, () => void>();

/** `snapshot` now, then a `status` push per mutation, until the socket closes. */
function openStatusStream(socket: SenderSocket, source: Orchestrator): void {
    socket.send(JSON.stringify({ type: "snapshot", status: source.status() }));
    statusSubscribers.set(
        socket,
        source.subscribe((status) => {
            socket.send(JSON.stringify({ type: "status", status }));
        }),
    );
}

function closeStatusStream(socket: SenderSocket): void {
    statusSubscribers.get(socket)?.();
    statusSubscribers.delete(socket);
}

export function createApp(orchestrator: Orchestrator, tickers: Orchestrator) {
    return (
        new Elysia({ name: "arbitrator-sender" })
            .use(
                openapi({
                    documentation: {
                        info: {
                            title: "Arbitrator Sender",
                            version: "0.0.0",
                        },
                        tags: [
                            {
                                name: "orchestrator",
                                description:
                                    "Start/stop exchanges and force reconcile",
                            },
                            {
                                name: "workers",
                                description: "Worker pool status",
                            },
                            {
                                name: "tickers",
                                description:
                                    "Ticker (last price) workers for the maker signal board",
                            },
                            {
                                name: "events",
                                description: "Server-push status stream",
                            },
                        ],
                    },
                }),
            )
            // v2 severable WebSocket capability: `.ws()` needs this provider.
            .use(websocket())
            .use(listerPlugin)
            .use(orchestratorPlugin(orchestrator))
            .use(tickerOrchestratorPlugin(tickers))
            .use(eventsPlugin(orchestrator, tickers))
            .post(
                "/exchanges/:slug/start",
                {
                    params: slugParams,
                    response: {
                        200: senderStartResponseSchema,
                        501: senderMessageSchema,
                    },
                    detail: {
                        summary: "Start an exchange worker",
                        tags: ["orchestrator"],
                    },
                },
                ({ params, orchestrator, set }) => {
                    const result = orchestrator.start(params.slug);
                    if (!result.ok) {
                        set.status = 501;
                        return { message: result.reason };
                    }
                    return { started: params.slug };
                },
            )
            .post(
                "/exchanges/:slug/stop",
                {
                    params: slugParams,
                    response: { 200: senderStopResponseSchema },
                    detail: {
                        summary: "Stop an exchange worker",
                        tags: ["orchestrator"],
                    },
                },
                ({ params, orchestrator }) => {
                    orchestrator.stop(params.slug);
                    return { stopped: params.slug };
                },
            )
            /**
             * Force a full reconcile from current lister metadata. Safety valve for a
             * missed `metadata.changed` event (e.g. the broker was down when it fired).
             */
            .post(
                "/reconcile",
                {
                    response: { 200: orchestratorStatusSchema },
                    detail: {
                        summary: "Force a full reconcile against lister",
                        tags: ["orchestrator"],
                    },
                },
                async ({ orchestrator }) => {
                    await orchestrator.runReconcile();
                    return orchestrator.status();
                },
            )
            .get(
                "/exchanges",
                {
                    response: { 200: orchestratorStatusSchema },
                    detail: {
                        summary: "Orchestrator status for every exchange",
                        tags: ["workers"],
                    },
                },
                ({ orchestrator }) => orchestrator.status(),
            )
            .get(
                "/workers",
                {
                    response: { 200: workersResponseSchema },
                    detail: {
                        summary: "Worker pool status",
                        tags: ["workers"],
                    },
                },
                ({ orchestrator }) => ({
                    workers: orchestrator.status().workers,
                }),
            )
            /**
             * Event-driven status stream for the UI. Sends one `snapshot` on
             * connect, then a `status` push on every orchestrator mutation —
             * start/stop, reconcile topology change, worker state report,
             * unexpected death and respawn. The UI fans those pushes out to its
             * own `/workers/ws` browsers, so nothing polls `GET /exchanges`.
             *
             * Server-push only, so it stays out of the OpenAPI document.
             */
            .ws("/exchanges/ws", {
                detail: { tags: ["events"], hide: true },
                open(ws) {
                    openStatusStream(
                        ws as unknown as SenderSocket,
                        orchestrator,
                    );
                },
                close(ws) {
                    closeStatusStream(ws as unknown as SenderSocket);
                },
                message() {
                    // Server-push only; client messages are ignored.
                },
            })
            .post(
                "/tickers/:slug/start",
                {
                    params: slugParams,
                    response: {
                        200: senderStartResponseSchema,
                        501: senderMessageSchema,
                    },
                    detail: {
                        summary: "Start an exchange's ticker worker",
                        tags: ["tickers"],
                    },
                },
                ({ params, tickers, set }) => {
                    const result = tickers.start(params.slug);
                    if (!result.ok) {
                        set.status = 501;
                        return { message: result.reason };
                    }
                    return { started: params.slug };
                },
            )
            .post(
                "/tickers/:slug/stop",
                {
                    params: slugParams,
                    response: { 200: senderStopResponseSchema },
                    detail: {
                        summary: "Stop an exchange's ticker worker",
                        tags: ["tickers"],
                    },
                },
                ({ params, tickers }) => {
                    tickers.stop(params.slug);
                    return { stopped: params.slug };
                },
            )
            .post(
                "/tickers/reconcile",
                {
                    response: { 200: orchestratorStatusSchema },
                    detail: {
                        summary: "Force a full ticker reconcile against lister",
                        tags: ["tickers"],
                    },
                },
                async ({ tickers }) => {
                    await tickers.runReconcile();
                    return tickers.status();
                },
            )
            .get(
                "/tickers",
                {
                    response: { 200: orchestratorStatusSchema },
                    detail: {
                        summary:
                            "Ticker orchestrator status for every exchange",
                        tags: ["tickers"],
                    },
                },
                ({ tickers }) => tickers.status(),
            )
            /** Same push protocol as `/exchanges/ws`, for the ticker workers. */
            .ws("/tickers/ws", {
                detail: { tags: ["events"], hide: true },
                open(ws) {
                    openStatusStream(ws as unknown as SenderSocket, tickers);
                },
                close(ws) {
                    closeStatusStream(ws as unknown as SenderSocket);
                },
                message() {
                    // Server-push only; client messages are ignored.
                },
            })
    );
}

export const orchestrator = createOrchestrator(listerClient);
export const tickers = createTickerOrchestrator(listerClient);
export const app = createApp(orchestrator, tickers);
export type App = typeof app;
