# apps/receiver

RabbitMQ orderbook consumer. Converts prices to IDR, computes the price at the
configured volume target, and writes per-venue quotes to the Redis hash
`opportunity-quotes` (field `<exchangeId>:<cmcId>`). Never touches Postgres;
lister joins these quotes onto its transfer legs.

## Run

```bash
bun run dev            # supervisor: one sharded worker per CPU (src/main.ts)
bun run build          # standalone binary dist/arbitrator-receiver (src/bin.ts)
./dist/arbitrator-receiver   # supervisor re-runs itself as shards
bun test src/multiplier.test.ts
```

No `typecheck` script; `bun --check` works from the directory.

## Structure

```
src/main.ts        supervisor: spawns N workers (`--shard=<i>/<n>`) from source
src/index.ts       worker: lister exchange/multiplier/settings lookup, consume,
                   conflate newest book per (venue,coin), HSET quotes, manual ack
src/multiplier.ts  batched-ticker size from exchangeSymbol (`1000SATS` → 1000)
src/bin.ts         compiled executable entry: supervisor or `--worker`
build.ts           compiles src/bin.ts
```

Compiled detection: `import.meta.path` starts with `/$bunfs/`; compiled
supervisor re-runs `process.execPath` with `--worker`.

## Non-obvious rules

- Imports only `@arbitrator/contracts`, `@arbitrator/sdk`, logger/messaging —
  never sender or lister internals. No database (`DATABASE_URL` unneeded).
- On boot it loads exchanges from lister (slug→id map, IDR-quoted set). Lister
  unreachable → `process.exit(1)`. Refreshes every 60s; new exchanges get a
  consumer on the shard they hash to (no restart). Failed refresh keeps old
  list. Also builds batched-ticker multiplier table from lister markets+coins.
- USDT/IDR rate: Redis `last-price:usdt` (written by lister cron), cached 5 min,
  fallback `17869`. IDR-quoted exchanges skip conversion.
- **Sharding by exchange (FNV of slug):** a worker only consumes its shard's
  queues, so one process sees every book of a venue in order. Never competing
  writers. Queue per exchange: `Queues.orderbookFor(slug)` (durable, declared
  here). Prefetch 4000.
- **Quotes in Redis, no locks:** newest book per (venue, coin) wins; older
  pending book is acked when superseded. Batched `HSET` to
  `OpportunityQuotesKey`; failed batch retried unacked after 1s. Manual ack
  after write. Unacked in low hundreds is batch in flight, not backlog.
- Settings come from Redis key `SettingsKey` and pub/sub `SettingsChannel`
  (`minimumSearchVolume`, `disabledRoutingPairs` is lister/sender concern).
  Reloaded every 60s as fallback.
- Volume search accumulates IDR notional: USDT books use `price * qty`, IDR
  books carry IDR notional in qty (workers normalize). `multiplierFor` divides
  batch-quoted prices (e.g. `1000SATS`) and scales quantities so notional is
  preserved; applies to IDR venues too.
- Logs throughput/lag stats every 10s per shard.

## Env

`AMQP_URL` (`RABBITMQ_URL` alias), `AMQP_EXCHANGE`, `REDIS_URL`, `LISTER_URL`.
See `apps/receiver/.env.example`.
