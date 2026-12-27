# apps/sender

Exchange worker orchestrator on `:3002` (OpenAPI at `/openapi`) + Eden client
target. Owns a `node:worker_threads` pool driving per-exchange orderbook
workers. Workers publish normalized orderbooks straight to RabbitMQ; the parent
only handles control/status.

## Run

```bash
bun run dev            # bun run --watch src/index.ts
bun run typecheck      # bun check (also focused: bunx tsc -p tsconfig.app.json --noEmit)
bun run build          # compile dist/arbitrator-sender (workers embedded)
bun test apps/sender/src
```

## Structure

```
src/app.ts            createApp(): routes, WS, plugins; exports app + App type
src/index.ts          app.listen(3002) unless inAotBuild()
src/orchestrator/
  service.ts          started set, debounced single-flight reconcile, status/notify
  reconcile.ts        PURE desired-state reconciler (tested; no I/O/time/random)
  registry.ts         workerAdapters map: per-exchange adapter config + Worker factory
  pool.ts             thread pool, respawn on unexpected death (tested)
  bootstrap.ts        wiring (pool + Orchestrator)
  lister.ts           ListerGateway over injected Eden client
src/plugins/          lister (decorate lister), orchestrator (decorate + initial
                      reconcile), events (consume metadata.changed)
src/workers/
  protocol.ts         bootstrap/onCommand/postState/createOrderbookPublisher
  book-stream.ts      shared snapshot+delta runtime (OKX/Bitget/Bybit)
  local-orderbook.ts  local book merge/sequence checks (tested)
  adapters/*.ts       exchange frame parsers/sequence rules (tested)
  orderbooks/*.ts     one entry per venue
  <venue>.ts          wire parsing helpers for venues with custom protocols
src/vendor/           generated MEXC protobuf bindings (mexc worker only)
```

## Routes

`POST /exchanges/:slug/start`, `POST /exchanges/:slug/stop`,
`POST /exchanges/start-batch`, `POST /exchanges/stop-batch`, `POST /reconcile`,
`GET /exchanges`, `GET /workers`, `WS /exchanges/ws` (server-push status).
Unknown slug start returns 501; batch start reports skipped slugs.

## Workers / adapters

Registered slugs (`orchestrator/registry.ts`): `binance`, `gate`, `bybit`,
`bitget`, `okx`, `kucoin`, `mexc`, `lbank`, `htx`, `indodax`, `pintu`,
`mobee`, `pluang`, `tokocrypto`, `rekeningku-com` (Reku). `htx` lives in
`workers/orderbooks/htx.ts` with wire helpers in `workers/htx.ts`.

## Non-obvious rules

- **`reconcile.ts` stays pure** (no I/O, time, randomness); I/O lives in
  `service.ts`/`pool.ts`. Reconcile is level-triggered: recompute full desired
  state, apply only the delta; never apply event diffs directly.
- **Control vs data plane:** `postMessage` carries only control
  (`workerCommandSchema`/`workerEventSchema`); orderbooks go directly from
  worker to RabbitMQ via `sendToQueueNow` (non-persistent, queue
  `Queues.orderbookFor(exchange)`). Don't proxy books through the parent.
- A worker's `createOrderbookPublisher` asserts its queue first, so exchanges
  added at runtime have a queue to publish into.
- `src/index.ts` exports `app` and only listens when `!inAotBuild()` so AOT
  route capture doesn't open sockets or consume RabbitMQ.
- Worker paths in `registry.ts` must stay **literals** (AOT bundler check). A
  new worker entry must also be added to `build.ts` `entrypoints` and
  `tsconfig.app.json` `include` (mexc currently excluded from focused tsc).
- Started exchanges need lister (`LISTER_URL`) reachable; Eden rejects instead
  of returning error tuples, so fire-and-forget calls must `.catch()`.
- Metadata events (`metadata.changed` via `Queues.metadataChanged`) trigger a
  debounced (300ms) full reconcile. Fewer than 2 started exchanges → stop all
  workers and clear persisted opportunities (`syncOpportunities([])`).
- `LocalOrderbook`/`book-stream` handles snapshot+delta venues (OKX, Bitget,
  Bybit): no publish before snapshot, resync on sequence break or crossed book,
  snapshot watchdog (15s, 3 attempts), replay subscriptions on reconnect.
  Adapters own parsing + sequence rules only; tests use captured frames.
- Exchange-specific gotchas (Indodax pair ids, Pintu heartbeat, Reku Phoenix
  socket, Mobee protobuf, Pluang signing/4-topic limit, LBank V3 quirks, HTX
  MBP feed, Tokocrypto dual cloud hosts) are documented in comments in the
  respective `workers/orderbooks/*.ts` and `workers/*.ts`; preserve them.
- Indonesian ISP DNS may block many exchange hosts; use resolver 1.1.1.1.

## Env

`LISTER_URL`, `AMQP_URL`/`AMQP_EXCHANGE`, `REDIS_URL`. See
`apps/sender/.env.example`.
