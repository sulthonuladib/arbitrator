import {
    liveBooksSchema,
    orchestratorStatusSchema,
    senderBatchRequestSchema,
    senderBatchStartResponseSchema,
    senderBatchStopResponseSchema,
    senderMessageSchema,
    senderStartResponseSchema,
    senderStopResponseSchema,
    subscriptionDiagnosticsSchema,
    workerStatusSchema,
} from "@arbitrator/contracts";
import { openapi } from "@elysia/openapi";
import { Elysia } from "elysia";
import { websocket } from "elysia/websocket";
import { Type as t } from "typebox";

import { createOrchestrator } from "./orchestrator/bootstrap";
import type { Orchestrator } from "./orchestrator/service";
import { eventsPlugin } from "./plugins/events";
import { listerClient, listerPlugin } from "./plugins/lister";
import { orchestratorPlugin } from "./plugins/orchestrator";

/** What the status fan-out needs from a socket. */
type SenderSocket = { send(data: string): void };

const slugParams = t.Object({ slug: t.String({ minLength: 1 }) });

const workersResponseSchema = t.Object({
    workers: t.Array(workerStatusSchema),
});

/** One sender WS subscriber per connected UI. Unsubscribed on close. */
const statusSubscribers = new Map<SenderSocket, () => void>();

export function createApp(orchestrator: Orchestrator) {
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
            .use(eventsPlugin(orchestrator))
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
            .post(
                "/exchanges/start-batch",
                {
                    body: senderBatchRequestSchema,
                    response: { 200: senderBatchStartResponseSchema },
                    detail: {
                        summary: "Start several exchange workers in one batch",
                        tags: ["orchestrator"],
                    },
                },
                ({ body, orchestrator }) => orchestrator.startBatch(body.slugs),
            )
            .post(
                "/exchanges/stop-batch",
                {
                    body: senderBatchRequestSchema,
                    response: { 200: senderBatchStopResponseSchema },
                    detail: {
                        summary: "Stop several exchange workers in one batch",
                        tags: ["orchestrator"],
                    },
                },
                ({ body, orchestrator }) => orchestrator.stopBatch(body.slugs),
            )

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
            .get(
                "/books",
                {
                    response: { 200: liveBooksSchema },
                    detail: {
                        summary: "Coins whose book follows the exchange now",
                        tags: ["workers"],
                    },
                },
                ({ orchestrator }) => orchestrator.liveBooks(),
            )
            .get(
                "/diagnostics",
                {
                    response: { 200: subscriptionDiagnosticsSchema },
                    detail: {
                        summary:
                            "Ephemeral subscription failures and worker errors",
                        tags: ["workers"],
                    },
                },
                ({ orchestrator }) => orchestrator.diagnosticsSnapshot(),
            )

            .ws("/exchanges/ws", {
                detail: { tags: ["events"], hide: true },
                open(ws) {
                    const socket: SenderSocket = ws;
                    socket.send(
                        JSON.stringify({
                            type: "snapshot",
                            status: orchestrator.status(),
                        }),
                    );
                    statusSubscribers.set(
                        socket,
                        orchestrator.subscribe((status) => {
                            socket.send(
                                JSON.stringify({ type: "status", status }),
                            );
                        }),
                    );
                },
                close(ws) {
                    const socket: SenderSocket = ws;
                    statusSubscribers.get(socket)?.();
                    statusSubscribers.delete(socket);
                },
                message() {
                    // Server-push only; client messages are ignored.
                },
            })
    );
}

export const orchestrator = createOrchestrator(listerClient);
export const app = createApp(orchestrator);

export type App = typeof app;
