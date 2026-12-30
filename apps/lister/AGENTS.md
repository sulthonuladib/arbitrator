# apps/lister

Source-of-truth API on `:3001` (OpenAPI at `/openapi`). Owns the Postgres
catalog via Drizzle and runtime settings; serves opportunities by joining
Postgres legs/labels with Redis quotes. All services and CLIs read/write it.

## Run

```bash
bun run dev            # bun run --watch src/index.ts
bun run start
bun run build          # standalone binary dist/arbitrator-lister
bun run db:generate    # drizzle-kit generate (migrations)
bun run db:migrate
bun run db:studio
bun run typecheck      # bun --check
```

## Structure

```
src/index.ts           app.listen(3001) + startLastPriceScheduler() unless AOT build
src/app.ts             Elysia app: cors, openapi, all routes; exports App type for SDK
src/core/<entity>/     chain, chain-link, cryptocurrency, exchange, market,
                       opportunity, settings, analytics, utility
  <entity>.ts          data access/domain logic
  <entity>.route.ts    Elysia route plugin (options before handler)
  <entity>.sql.ts      Drizzle table (schema glob is src/**/*.sql.ts)
  <entity>.schema.ts   TypeBox/route schemas
src/common/            pagination, shared schemas, typebox helpers
src/database/          connection.ts (bun-sql), relations.ts, schema.ts
src/events/            publishMetadataChanged (best-effort, via RabbitMQ)
src/last-price/        GET /last-price/:symbol + 5-min Indodax ticker cron
src/plugins/           database, events decorators
```

## Routes

- CRUD/list: `/exchange`, `/cryptocurrency`, `/chain`, `/chain-link`, `/market`
  (plus `/market/detailed`, `/market/available-exchanges`,
  `/chain-link/detailed`, `/chain-link/available-chains`,
  `/exchange/:id/cryptocurrencies`, `/cryptocurrency/:id/routes`).
- `/market/transferable-coins` (POST; sender's desired subscriptions),
  `/market/assign`, `/market/unassign`.
- `/opportunity` GET (old search, at the minimum volume from the settings),
  `/opportunity/volume` GET (the engine's results), `/opportunity/sync` POST.
- `/settings` GET/PATCH.
- `/analytics/transfer-gaps`.
- `/last-price/:symbol`.
- `/utility/ping`, dev-only `/utility/clear-database`.
- `/openapi` (JSON at `/openapi/json`).

## Non-obvious rules

- **Opportunities live in Redis, not Postgres.** `Opportunity.sync` derives legs
  from markets + chain links and stores JSON under `OpportunityLegsKey`; quotes
  hash `OpportunityQuotesKey` is written by receiver. `Opportunity.list` joins
  in memory, caches labels 30s (dropped on sync), reads quotes with a 100ms
  cache. See `packages/contracts/src/quote.ts`.
- **`Opportunity.listByVolume` only reads the engine's results** (Redis
  `volume-signals`): it adds names, picks one volume, filters and ranks
  (`opportunity.volume.ts`, tested). No market math belongs here.
  `computedAt: null` means the engine is not running.
- **Publish after mutations:** any mutation affecting transferability calls
  `void events.publishMetadataChanged({ entity, action, ... })`. Best-effort;
  sender full-reconciles on every event. `utility/clear-database` intentionally
  doesn't.
- Elysia v2 arg order: `.get(path, { query, body, params, response, detail },
  handler)`. Register static segments (e.g. `/market/detailed`) before `/:id`.
- Errors are HTTP statuses (`set.status = 404/409/500`) returning `{ message }`.
- Tables must be `*.sql.ts` under `src/` or drizzle-kit misses them. Migrations
  in `migrations/` are generated; don't hand-write.
- Search in list endpoints goes through `defaultSearchCondition` in
  `src/common/pagination.ts`: non-text columns are cast to `text` before ILIKE
  (integer dataType is `"number int32"`, enums `"string enum"`).
- `market.listTransferableCoins` is the sender's read model; keep it composable,
  don't bake signal logic into it.
- `last-price.scheduler.ts` writes `last-price:<symbol>` (Indodax `ticker_all`)
  every 5 min; receiver reads `last-price:usdt` for IDR conversion.
- Sender/UI use `@arbitrator/sdk` (Eden) built from `App`; route changes
  propagate types automatically.
- `src/__probe1*.ts` are local probe files; ignore unless working on them.

## Env

`DATABASE_URL`, `AMQP_URL`/`AMQP_EXCHANGE`, `REDIS_URL` (defaults in
`env-loader`). See `apps/lister/.env.example`.

## Docker

`Dockerfile` has `runtime` (Alpine, compiled binary) and `migrate` targets;
`deploy.compose.yaml` runs `lister-migrate` once before `lister`.
