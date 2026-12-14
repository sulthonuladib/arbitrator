# apps/receiver

Consumes normalized orderbook snapshots from RabbitMQ, converts prices to IDR,
finds the price at the volume target, and stores each venue's quote for the
coin in Redis. It never touches Postgres: lister joins the quotes onto the legs
(also in Redis) when it serves the signal board.

## Run

```bash
bun run dev            # bun run src/main.ts  (one sharded worker per CPU, from source)
bun run start
bun run build          # compiles one executable, dist/arbitrator-receiver (src/bin.ts)
bun run build --aot    # the same, compiled to machine code (Bun canary)
./dist/arbitrator-receiver   # supervisor; it re-runs itself as the workers
```

No `typecheck` script; `src/multiplier.test.ts` runs under `bun test`.

## Structure

```
src/main.ts            supervisor: one worker per CPU, `--shard=<i>/<n>`
src/index.ts           the worker: lister lookup + consume + conflate + HSET quotes + ack
src/multiplier.ts      batched-ticker size (`1000SATS` → 1000)
src/bin.ts             entry of the compiled executable: supervisor, or `--worker`
build.ts               compiles src/bin.ts into dist/arbitrator-receiver
```

From source, `main.ts` spawns `bun run src/index.ts --shard=<i>/<n>`. Compiled
(plain or `--aot`), it re-runs its own executable (`process.execPath`) with
`--worker`, so the image needs no bun and ships the runtime once. "Compiled" is
detected by `import.meta.path` starting with `/$bunfs/` (`--aot` keeps `.ts`
module names, so the suffix is not a signal). Workers are named through `argv0`
(`arbitrator-receiver-worker --worker --shard=<i>/<n>`) so `ps` shows them; Bun
does not reflect `process.title` in `ps`.

## Non-obvious rules

- The receiver may import `@arbitrator/contracts` and `@arbitrator/sdk` (the
  lister HTTP client), **never sender or lister internals**. It needs no
  database: no `DATABASE_URL`.
- On startup it lists exchanges from lister to build a slug→id map and the set of
  IDR-quoted exchanges. If lister is unreachable it `process.exit(1)`. The list
  is re-read every 60 s (`EXCHANGE_REFRESH_MS`) and every new exchange gets a
  consumer, so an exchange imported while the receiver runs (`--pintu`,
  `--mobee`) is picked up by the shard it hashes to without a restart. A failed
  refresh keeps the current list.
- USDT/IDR rate comes from Redis key `last-price:usdt` (written by the lister
  cron), cached in-process for 5 minutes, fallback `17869`. IDR-quoted exchanges
  (e.g. Indodax) skip conversion.
- **Quotes in Redis, no locks.** Each book becomes its venue's quote for the
  coin, one field of the `OpportunityQuotesKey` hash (field
  `<exchangeId>:<cmcId>`, per-field `HEXPIRE` of 60 s so a market that stops
  streaming drops out). Books are conflated to the newest per (venue, coin)
  and written in batches (`HSET` + `HEXPIRE`); writers share no row, so nothing
  locks. This replaced per-book `UPDATE`s of a Postgres `opportunity` table,
  which deadlocked under 20 competing processes (10k+ unacked) and lagged as a
  single process.
- **Sharded by exchange, never competing.** A worker consumes only the
  exchanges whose slug hashes (FNV) to its shard, so one process sees every
  book of a venue, in order: no older book overwrites a newer one and the
  conflation is exact. Parallelism is capped at the number of exchanges, and
  hashing can stack busy venues on one shard (measured: binance + okx + lbank).
  Measured locally (13 venues, ~2,200 books/s, 20 shards): lag avg 0–10 ms per
  shard / max 83 ms, unacked 3–261, RabbitMQ ~35% CPU.
- Manual ack: a book is acked once its batch is written (or a newer book of its
  venue and coin replaced it); a failed batch is retried unacked after 1 s.
  Each exchange owns a durable queue (`Queues.orderbookFor(slug)`) declared
  here. Unacked in the low hundreds is the batch in flight, not a backlog.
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
