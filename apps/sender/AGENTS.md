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
  worker-books.ts     which coins of a worker have an up-to-date book (tested)
  bootstrap.ts        wiring (pool + Orchestrator)
  lister.ts           ListerGateway over injected Eden client
  started-store.ts    started exchanges in Redis, so a restart resumes them
src/plugins/          lister (decorate lister), orchestrator (decorate + initial
                      reconcile), events (consume metadata.changed)
src/workers/
  protocol.ts         bootstrap/onCommand/postState/createOrderbookPublisher
  book-stream.ts      shared snapshot+delta runtime (OKX/Bitget/Bybit)
  local-orderbook.ts  local book merge/sequence checks (tested)
  book-outbox.ts      report published books, resend dropped ones (tested)
  latest-sender.ts    one book per coin per second, newest never dropped (tested)
  silent-books.ts     REST book for coins that do not push after subscribing (tested)
  idle-watch.ts       reconnect a socket that is open but dead (tested)
  request-budget.ts   burst + refill cap for resyncs and LBank replacements (tested)
  resync-queue.ts     batches resyncs, with a budget per coin (tested)
  late-watch.ts       notice a connection whose data arrives late (tested)
  lbank-socket.ts     LBank connection, swapped when it falls behind (tested)
  adapters/*.ts       exchange frame parsers/sequence rules (tested)
  orderbooks/*.ts     one entry per venue
  <venue>.ts          wire parsing helpers for venues with custom protocols
src/vendor/           generated MEXC protobuf bindings (mexc worker only)
```

## Routes

`POST /exchanges/:slug/start`, `POST /exchanges/:slug/stop`,
`POST /exchanges/start-batch`, `POST /exchanges/stop-batch`, `POST /reconcile`,
`GET /exchanges`, `GET /workers`, `GET /books` (coins whose book is up to date,
for engine), `WS /exchanges/ws` (server-push status).
Unknown slug start returns 501; batch start reports skipped slugs.

## Workers / adapters

Registered slugs (`orchestrator/registry.ts`): `binance`, `gate`, `bybit`,
`bitget`, `okx`, `kucoin`, `mexc`, `lbank`, `htx`, `indodax`, `pintu`,
`mobee`, `pluang`, `tokocrypto`, `rekeningku-com` (Reku), `aster-pro` (Aster). `htx` lives in
`workers/orderbooks/htx.ts` with wire helpers in `workers/htx.ts`.

## Non-obvious rules

- **`reconcile.ts` stays pure** (no I/O, time, randomness); I/O lives in
  `service.ts`/`pool.ts`. Reconcile is level-triggered: recompute full desired
  state, apply only the delta; never apply event diffs directly.
- **Control vs data plane:** `postMessage` carries only control
  (`workerCommandSchema`/`workerEventSchema`); orderbooks go directly from
  worker to RabbitMQ via `sendToQueueNow` (non-persistent, queue
  `Queues.orderbookFor(exchange)`). Don't proxy books through the parent.
- **Engine trusts a book only while the sender lists it in `GET /books`.** A
  coin is listed from its first published book until the worker calls
  `postStalled()` or the connection is lost for over 10 s. So call
  `postStalled()` whenever a coin's book stops following the exchange while the
  worker stays connected: resync, rejected subscription, emptied book. Its next
  published book lists it again.
- A worker with several sockets (Tokocrypto, Pluang) reports them with
  `postSocketsState()`, and the coins of a socket that drops with
  `postStalled()`; the coins on its other sockets stay listed.
- A worker's `createOrderbookPublisher` asserts its queue first, so exchanges
  added at runtime have a queue to publish into.
- `src/index.ts` exports `app` and only listens when `!inAotBuild()` so AOT
  route capture doesn't open sockets or consume RabbitMQ.
- Worker paths in `registry.ts` must stay **literals** (AOT bundler check). A
  new worker entry must also be added to `build.ts` `entrypoints` and
  `tsconfig.app.json` `include` (mexc currently excluded from focused tsc).
- **A restart resumes** what was started: every start/stop saves the list to
  Redis (`StartedExchangesKey`), and `resume()` loads it before the first
  reconcile, retrying until lister answers. Never reconcile before loading it:
  an empty set clears every persisted opportunity. Starts and stops made while
  it is loading are applied to the loaded list, and saved only then.
- Started exchanges need lister (`LISTER_URL`) reachable; Eden rejects instead
  of returning error tuples, so fire-and-forget calls must `.catch()`.
- Metadata events (`metadata.changed` via `Queues.metadataChanged`) trigger a
  debounced (300ms) full reconcile. Fewer than 2 started exchanges → stop all
  workers and clear persisted opportunities (`syncOpportunities([])`).
- `LocalOrderbook`/`book-stream` handles snapshot+delta venues (OKX, Bitget,
  Bybit): no publish before snapshot, resync on sequence break or crossed book,
  snapshot watchdog (15s, 3 attempts), replay subscriptions on reconnect.
  Adapters own parsing + sequence rules only; tests use captured frames.
- **Publish through `LatestSender.offer()`**, not with a plain "skip if sent
  less than 1 s ago" check: that drops the last update before a coin goes quiet
  and leaves an old price standing. (LBank, Reku, Mobee and Tokocrypto keep the
  newest book and flush it on their own tick, which is equivalent.)
- Gate, Indodax and Aster push a book only when it changes, so `SilentBooks` fetches
  coins still silent after 10 s. Their REST limits are per IP while each worker
  has its own queue: recheck `REST_INTERVAL_MS` if the worker count grows.
- `book-stream` resyncs are capped because OKX and Bitget limit subscribe
  requests per hour: per coin (3, then one every 3 minutes), so a coin that
  keeps breaking does not hold up the others, and per connection (20 batches,
  then one a minute).
- LBank delivers slower than it produces on many connections, and closes one
  that is about 40 s late, or sooner if it keeps getting requests. So
  `LbankSocket` replaces a connection 5 s late, and the worker re-requests
  silent coins only while pings are answered. Do not send on a late connection.
- Exchange-specific gotchas (Indodax pair ids, Pintu heartbeat, Reku Phoenix
  socket, Mobee protobuf, Pluang signing/4-topic limit, LBank V3 quirks, HTX
  MBP feed, Tokocrypto dual cloud hosts) are documented in comments in the
  respective `workers/orderbooks/*.ts` and `workers/*.ts`; preserve them.
- Indonesian ISP DNS may block many exchange hosts; use resolver 1.1.1.1.

## Env

`LISTER_URL`, `AMQP_URL`/`AMQP_EXCHANGE`, `REDIS_URL`. See
`apps/sender/.env.example`.
