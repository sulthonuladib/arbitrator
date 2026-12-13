# apps/receiver

Consumes normalized orderbook snapshots from RabbitMQ, converts prices to IDR,
finds the price at the volume target, and writes the matching `opportunity` legs
directly in the lister database.

## Run

```bash
bun run dev            # bun run src/main.ts  (spawns one worker per CPU)
bun run start
bun run build          # Bun.build -> dist (compile: true)
```

No `typecheck` or `test` script; `bun test` in `apps/receiver` runs the
multiplier and ticker tests.

## Structure

```
src/main.ts            supervisor: spawns one worker per CPU (Bun.spawn)
src/index.ts           the worker: lister lookup + consume + process + ack
build.ts               Bun.build compiles src/{main,index}.ts into dist
src/concurrent.ts      alternate batch-flush path (see gotcha)
src/main-concurrent.ts supervisor for the concurrent path
```

`main.ts` spawns `RECEIVER_WORKER ?? "src/index.ts"`; the Docker image sets
`RECEIVER_WORKER=dist/index.js`. `compose.yaml`/`deploy.compose.yaml` run
`dist/main.js`.

## Non-obvious rules

- The receiver may import `@arbitrator/contracts`, the lister data layer
  (`@arbitrator/lister/core/opportunity/opportunity`) and `@arbitrator/sdk` —
  **never sender internals.**
- On startup it lists exchanges from lister to build a slug→id map and the set of
  IDR-quoted exchanges. If lister is unreachable it `process.exit(1)`. The list
  is re-read every 60 s (`EXCHANGE_REFRESH_MS`) and every new exchange gets a
  consumer, so an exchange imported while the receiver runs (`--pintu`,
  `--mobee`) is picked up without a restart. Before this, such a queue sat at
  0 consumers and its opportunity legs stayed at price 0. A failed refresh
  keeps the current list.
- USDT/IDR rate comes from Redis key `last-price:usdt` (written by the lister
  cron), cached in-process for 5 minutes, fallback `17869`. IDR-quoted exchanges
  (e.g. Indodax) skip conversion.
- Manual ack: a message is acked only after the DB write succeeds; a throw leaves
  it unacked so the broker redelivers. Each exchange owns a durable queue
  (`Queues.orderbookFor(slug)`) declared here.
- Every exchange also has a ticker queue (`Queues.tickerFor(slug)`, maker
  signals). `handleTicker` normalizes a `TickerBatchEvent` with
  `normalizeTickerBatch` (`src/ticker.ts`, pure, tested: USDT × rate, ÷ batch
  multiplier) and upserts `ticker_price` via `PriceGap.applyTicker` with the
  batch's `ts`. Unlike
  orderbooks, a batch that fails to write is `nack`ed without requeue: later
  batches (and the publisher's 30 s full refresh) supersede it.
- `src/concurrent.ts` / `main-concurrent.ts` are an alternative batched
  implementation (flush interval, in-flight cap) not used by the default
  `src/main.ts`. Don't assume changes there affect production.
- Some tickers quote a batch instead of one token (`1000SATS`, `1000CHEEMS`,
  `1000CAT`, `1MBABYDOGE` on both Binance and Pluang). `src/multiplier.ts`
  reads the batch size off the ticker (a prefix only counts when the rest is
  the coin's CMC symbol, so `1INCH` / `10SET` / a coin literally named
  `1000SATS` stay per-token) and the receiver divides the price by it in
  `convertPrice`, for IDR-quoted venues too — Pluang quotes `1MBABYDOGE` in
  exactly that unit. Without it two venues look a thousandfold apart. The
  multiplier table is rebuilt with the exchange list (lister markets + coins),
  so a newly imported market is normalized without a restart.
- USDT books carry base quantity, IDR books carry IDR notional (`indodax`
  `idr_volume`, pluang `price × quantity`); both are used as the IDR notional
  the volume search accumulates, which is why normalizing a batched price also
  scales its quantity (notional must not move).
