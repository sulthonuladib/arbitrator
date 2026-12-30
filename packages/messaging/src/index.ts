import type { JsonValue } from "@arbitrator/contracts";
import { amqpUrl, env } from "@arbitrator/env-loader";
import { createLogger } from "@arbitrator/logger";
import { connect } from "amqplib";
import type { Channel, ConsumeMessage, RecoveringChannelModel } from "amqplib";

const logger = createLogger("arbitrator/messaging");

/** Topic exchange every service publishes to. */
export const AMQP_EXCHANGE = env.AMQP_EXCHANGE;

// ---------------------------------------------------------------- connection
let model: RecoveringChannelModel | undefined;
let connecting: Promise<RecoveringChannelModel> | undefined;

async function ensureModel(): Promise<RecoveringChannelModel> {
    if (model) return model;

    if (!connecting) {
        const url = amqpUrl();
        connecting = connect(url, {
            recovery: {
                waitForConnect: false,
                initialDelay: 200,
                maxDelay: 5_000,
                factor: 2,
                jitter: 0.2,
                maxRetries: Infinity,
                // Fail fast at boot; never give up once we have been connected.
                initialMaxRetries: 5,
            },
        })
            .then(async (m) => {
                m.on("connect", () =>
                    logger.info(`connected to rabbitmq at ${url}`),
                );
                m.on("disconnect", (error: Error) =>
                    logger.warn(`rabbitmq disconnected: ${error.message}`),
                );
                m.on("reconnect-scheduled", ({ attempt, delay }) =>
                    logger.warn(
                        `rabbitmq reconnect attempt ${attempt} in ${delay}ms`,
                    ),
                );
                m.on("reconnect-failed", (error: Error) =>
                    logger.error(`rabbitmq reconnect failed: ${error.message}`),
                );
                m.on("error", (error: Error) =>
                    logger.warn(`rabbitmq connection error: ${error.message}`),
                );
                await m.waitForConnect();
                model = m;

                return m;
            })
            .catch((cause: unknown) => {
                connecting = undefined;
                throw cause;
            });
    }

    return connecting;
}

// ---------------------------------------------------------------- publish
let publishChannel: Channel | undefined;
let ensuringPublisher: Promise<Channel> | undefined;

/** Queues already declared on the current publisher channel. */
const assertedQueues = new Set<string>();

/** Ensure the shared publisher channel and exchange exist. */
export function ensurePublisher(): Promise<Channel> {
    if (publishChannel) return Promise.resolve(publishChannel);

    if (ensuringPublisher) return ensuringPublisher;

    const pending = ensureModel().then(async (m) => {
        const channel = await m.createChannel();
        channel.on("error", (error: Error) =>
            logger.warn(`rabbitmq publisher channel error: ${error.message}`),
        );
        channel.on("close", () => {
            if (publishChannel !== channel) return;
            publishChannel = undefined;
            // A new channel has to declare the queues again from its own scope.
            assertedQueues.clear();
        });
        await channel.assertExchange(AMQP_EXCHANGE, "topic", { durable: true });
        publishChannel = channel;

        return channel;
    });

    ensuringPublisher = pending.finally(() => {
        ensuringPublisher = undefined;
    });

    return ensuringPublisher;
}

function publishOn(
    channel: Channel,
    routingKey: string,
    payload: JsonValue,
    persistent: boolean,
): boolean {
    return channel.publish(
        AMQP_EXCHANGE,
        routingKey,
        Buffer.from(JSON.stringify(payload)),
        {
            contentType: "application/json",
            persistent,
            timestamp: Date.now(),
        },
    );
}

export async function publish(
    routingKey: string,
    payload: JsonValue,
    options: { persistent?: boolean } = {},
): Promise<boolean> {
    try {
        const channel = await ensurePublisher();

        return publishOn(
            channel,
            routingKey,
            payload,
            options.persistent ?? false,
        );
    } catch (error: unknown) {
        logger.warn(
            `rabbitmq publish to ${routingKey} failed: ${String(error)}`,
        );

        return false;
    }
}

export function publishNow(
    routingKey: string,
    payload: JsonValue,
    persistent = false,
): boolean {
    const channel = publishChannel;

    if (!channel) {
        void ensurePublisher().catch(() => {});

        return false;
    }

    return publishOn(channel, routingKey, payload, persistent);
}

export async function ensureQueue(
    queue: string,
    durable = true,
): Promise<void> {
    if (assertedQueues.has(queue)) return;
    const channel = await ensurePublisher();
    await channel.assertQueue(queue, { durable });
    assertedQueues.add(queue);
}

/**
 * Send without waiting. Returns whether it was handed to RabbitMQ: `false`
 * means it was dropped, because there is no connection right now.
 */
export function sendToQueueNow(
    queue: string,
    payload: JsonValue,
    persistent = false,
): boolean {
    const channel = publishChannel;

    if (!channel) {
        void ensurePublisher().catch(() => {});

        return false;
    }

    // Its own result only says whether the write buffer is full, not a drop.
    channel.sendToQueue(queue, Buffer.from(JSON.stringify(payload)), {
        contentType: "application/json",
        persistent,
        timestamp: Date.now(),
    });

    return true;
}

// ---------------------------------------------------------------- consume
export type Delivery = {
    readonly body: Buffer;
    readonly routingKey: string;
    readonly redelivered: boolean;
    /** When it was published, in Unix ms; absent if the publisher did not say. */
    readonly sentAt: number | undefined;
    /** The parsed body: check it against its schema before use. */
    json(): JsonValue;
    ack(): void;
    nack(requeue?: boolean): void;
};

export type SubscribeOptions = {
    queue: string;

    patterns?: string[];
    prefetch?: number;
    durable?: boolean;

    autoDelete?: boolean;
    /** Max queued messages before the broker drops the oldest. */
    maxLength?: number;
};

export type Consumer = AsyncIterable<Delivery> & {
    close(): Promise<void>;
};

const isTimestamp = (value: unknown): value is number =>
    typeof value === "number" && value > 0;

type Buffered = { channel: Channel; message: ConsumeMessage };

class ConsumerImpl implements Consumer {
    private readonly options: SubscribeOptions & {
        patterns: string[];
        prefetch: number;
        durable: boolean;
        autoDelete: boolean;
    };
    private channel: Channel | undefined;
    private consumerTag: string | undefined;
    private starting = false;
    private stopped = false;
    private retryTimer: ReturnType<typeof setTimeout> | undefined;
    private buffer: Buffered[] = [];
    private waiter: ((value: Delivery | undefined) => void) | undefined;

    constructor(options: SubscribeOptions) {
        this.options = {
            patterns: [],
            prefetch: 32,
            durable: false,
            autoDelete: false,
            ...options,
        };
        void this.start();
    }

    private async start(): Promise<void> {
        if (this.stopped || this.starting || this.channel) return;
        this.starting = true;

        try {
            const m = await ensureModel();

            if (this.stopped) return;

            const channel = await m.createChannel();

            if (this.stopped) {
                await channel.close().catch(() => {});

                return;
            }

            channel.on("error", (error: Error) =>
                logger.warn(
                    `rabbitmq consumer channel error on ${this.options.queue}: ${error.message}`,
                ),
            );
            channel.on("close", () => {
                if (this.channel !== channel) return;
                this.channel = undefined;
                this.consumerTag = undefined;
                this.scheduleRetry();
            });

            if (this.options.patterns.length > 0) {
                await channel.assertExchange(AMQP_EXCHANGE, "topic", {
                    durable: true,
                });
            }

            await channel.assertQueue(this.options.queue, {
                durable: this.options.durable,
                autoDelete: this.options.autoDelete,
                // amqplib only sets `x-max-length` when this is defined.
                maxLength: this.options.maxLength,
            });

            for (const pattern of this.options.patterns) {
                await channel.bindQueue(
                    this.options.queue,
                    AMQP_EXCHANGE,
                    pattern,
                );
            }

            await channel.prefetch(this.options.prefetch);

            const { consumerTag } = await channel.consume(
                this.options.queue,
                (message) => this.handleMessage(channel, message),
                { noAck: false },
            );

            this.channel = channel;
            this.consumerTag = consumerTag;

            const binding =
                this.options.patterns.length > 0
                    ? ` [${this.options.patterns.join(", ")}]`
                    : "";

            logger.info(`rabbitmq consuming ${this.options.queue}${binding}`);
        } catch (error: unknown) {
            logger.warn(
                `rabbitmq subscribe to ${this.options.queue} failed: ${String(error)}`,
            );
            this.scheduleRetry();
        } finally {
            this.starting = false;
        }
    }

    private scheduleRetry(): void {
        if (this.stopped || this.retryTimer) return;
        this.retryTimer = setTimeout(() => {
            this.retryTimer = undefined;
            void this.start();
        }, 2_000);
    }

    private handleMessage(
        channel: Channel,
        message: ConsumeMessage | null,
    ): void {
        // Broker-initiated cancel: channel close follows and restarts us.
        if (message === null) return;

        if (this.stopped) {
            this.safe(() => channel.nack(message, false, true));

            return;
        }

        const delivery = this.makeDelivery(channel, message);
        const waiter = this.waiter;

        if (waiter) {
            this.waiter = undefined;
            waiter(delivery);

            return;
        }

        this.buffer.push({ channel, message });
    }

    private makeDelivery(channel: Channel, message: ConsumeMessage): Delivery {
        const timestamp: unknown = message.properties.timestamp;

        return {
            body: message.content,
            routingKey: message.fields.routingKey,
            redelivered: message.fields.redelivered,
            sentAt: isTimestamp(timestamp) ? timestamp : undefined,
            json(): JsonValue {
                return JSON.parse(message.content.toString("utf8"));
            },
            ack: () => this.safe(() => channel.ack(message)),
            nack: (requeue = false) =>
                this.safe(() => channel.nack(message, false, requeue)),
        };
    }

    private safe(action: () => void): void {
        try {
            action();
        } catch {
            // The channel is gone; the broker will redeliver unacked messages.
        }
    }

    private next(): Promise<Delivery | undefined> {
        if (this.stopped) return Promise.resolve(undefined);
        const buffered = this.buffer.shift();

        if (buffered) {
            return Promise.resolve(
                this.makeDelivery(buffered.channel, buffered.message),
            );
        }

        return new Promise((resolve) => {
            this.waiter = resolve;
        });
    }

    async *[Symbol.asyncIterator](): AsyncIterator<Delivery> {
        while (!this.stopped) {
            const delivery = await this.next();

            if (delivery === undefined) return;
            yield delivery;
        }
    }

    async close(): Promise<void> {
        if (this.stopped) return;
        this.stopped = true;

        if (this.retryTimer) {
            clearTimeout(this.retryTimer);
            this.retryTimer = undefined;
        }

        this.waiter?.(undefined);
        this.waiter = undefined;

        // Requeue anything delivered by the broker but never pulled by the caller.
        for (const { channel, message } of this.buffer) {
            this.safe(() => channel.nack(message, false, true));
        }

        this.buffer = [];

        const channel = this.channel;
        const consumerTag = this.consumerTag;
        this.channel = undefined;
        this.consumerTag = undefined;

        if (channel) {
            if (consumerTag) {
                await channel.cancel(consumerTag).catch(() => {});
            }

            await channel.close().catch(() => {});
        }
    }
}

/** Subscribe to routing keys via a named queue. Manual ack, one ack per delivery. */
export function subscribe(options: SubscribeOptions): Consumer {
    return new ConsumerImpl(options);
}

/** Close the shared connection. Consumers should be closed first. */
export async function closeMessaging(): Promise<void> {
    if (publishChannel) {
        await publishChannel.close().catch(() => {});
        publishChannel = undefined;
    }

    if (model) {
        await model.close().catch(() => {});
        model = undefined;
    }

    connecting = undefined;
}
