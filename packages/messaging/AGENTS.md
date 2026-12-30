# packages/messaging

Shared RabbitMQ (`amqplib`) wrapper for lister, sender, and receiver.

## API (`src/index.ts`)

- `publish(routingKey, payload, { persistent })` — async, best-effort, never
  throws (returns `false` on failure). For request paths (lister events).
- `publishNow(...)` / `sendToQueueNow(queue, payload, persistent)` — sync
  fire-and-forget for hot paths (orderbook workers); drop the message when the
  channel is not ready, and kick reconnect. `sendToQueueNow` returns `false`
  only for a drop, so the caller can send its newest one again.
- `subscribe({ queue, patterns?, prefetch?, durable?, autoDelete?, maxLength? })`
  → async-iterable `Consumer` with **manual ack** (`delivery.ack()` after success;
  throwing leaves it unacked for redelivery). `patterns` binds to the topic
  exchange; omit for direct-to-queue sends. `Delivery` has `.json()` and
  `.sentAt` (when it was published, Unix ms).
- `ensurePublisher()`, `ensureQueue(queue, durable?)`, `closeMessaging()`,
  `AMQP_EXCHANGE`.

## Non-obvious rules

- Env: `AMQP_URL` (falls back to `RABBITMQ_URL`), `AMQP_EXCHANGE` (default
  `arbitrator`). Initial connect rejects after 5 tries (callers can degrade);
  after connecting it reconnects forever (amqplib recovery).
- amqplib recovery reconnects the model but does not recreate channels —
  `ConsumerImpl` recreates its channel/consumer on close; keep that pattern for
  new channels.
- `sendToQueueNow` to an undeclared queue is silently dropped: the publisher must
  `await ensureQueue(queue)` before its first send (hence
  `createOrderbookPublisher` asserts its queue).
- Routing keys/queue names come from `@arbitrator/contracts`; don't hardcode.

Deps: `amqplib` (`catalog:core`), `@types/amqplib`.
