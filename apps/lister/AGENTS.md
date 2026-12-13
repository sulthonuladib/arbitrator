# apps/lister

Source of truth for arbitration data. Elysia API on `:3001` (OpenAPI at
`/openapi`, spec at `/openapi/json`), Postgres via drizzle (`drizzle-orm/bun-sql`).
The UI, sender, receiver and cmc-collector all read from it.

## Run

```bash
bun run dev            # bun run --watch src/index.ts
bun run build          # bun build --target=bun ./src/index.ts --outdir=./dist
bun run db:generate    # drizzle-kit generate
bun run db:migrate     # drizzle-kit migrate
bun run db:studio      # drizzle-kit studio
bun run typecheck      # bun --check
```

Entry: `src/index.ts` — listens on `:3001` with the Elysia `app` from
`src/app.ts`, then `startLastPriceScheduler()`. `src/app.ts` registers `cors()`,
`openapi()` and every route plugin; it also exports the `App` type the SDK's Eden
client is built from.

## Structure

```
src/core/<entity>/     chain, chain-link, cryptocurrency, exchange, market, opportunity, utility
  <entity>.ts          data-access namespace / domain logic
  <entity>.route.ts    Elysia route plugin (options before handler)
  <entity>.sql.ts      drizzle table (this is the schema glob target)
  <entity>.schema.ts   zod schemas
src/core/{constants,schemas,types}.ts   public subpath exports (@arbitrator/lister/{types,constants,schemas})
src/database/          connection.ts, relations.ts, schema.ts
src/events/            metadata.ts (publishMetadataChanged), publisher.ts
src/last-price/        route plugin + Bun.cron scheduler
src/common/            shared pagination helpers + `{ message }` error schema
```

## Non-obvious rules

- **Elysia v2 arg order.** `.get(path, { query, body, params, response, detail },
handler)` — options _before_ the handler. The v1 handler-first order still
  compiles but silently destroys inference. Register static segments
  (`/market/detailed`) before their `/:id` siblings.
- **Errors are HTTP statuses.** `set.status = 404 | 409 | 500` returning
  `{ message }`; there is no `ORPCError` anymore.
- **Publish after mutations.** Every mutation that changes transferability must
  call `void publishMetadataChanged({ entity, action, ... })` (from `src/events`).
  It is best-effort, validates against the contracts schema, and never throws —
  a lost event is a latency bug, the sender full-reconciles.
  `utility.clearDatabase` is dev-only and intentionally does not publish.
- Drizzle schema glob is `src/**/*.sql.ts` (see `drizzle.config.ts`). Do not put
  table definitions elsewhere or migrations will miss them.
- `DATABASE_URL` falls back to `postgres://postgres:postgres@localhost:5432/arbitrator`.
- All list endpoints search through `defaultSearchCondition`
  (`src/common/pagination.ts`): drizzle's `dataType` is **not** `"number"` for
  integer columns (it is `"number int32"`) and enums are `"string enum"`, so
  match on the type family and cast non-text columns to `text` before `ILIKE`.
  A bare `ilike` on `integer`/enum is a Postgres type error (HTTP 500), and
  `eq(column, Number(search))` sends `NaN` for any non-numeric term. Covered by
  `pagination.test.ts`.
- `market.listTransferableCoins` is the sender's read-model: directed,
  `tradeEnabled` required on both markets, deduped unordered pairs. Keep it
  composable (a future signal feature will add filters) — don't bake signal logic in.
- Maker signals (`src/core/price-gap/`): `price_gap` holds **legs only** —
  the same directed legs as `opportunity` (`PriceGap.sync` reuses
  `Opportunity.computeRoutes`), synced by the sender's **ticker** orchestrator
  (`POST /price-gap/sync`). Prices live once per (exchange, coin) in
  `ticker_price`, upserted by the receiver (`PriceGap.applyTicker`, rows sorted
  by coin, never overwritten by an older batch) and joined twice at read time
  by `GET /price-gap` (gap computed in SQL; `maxAgeMs` drops legs whose older
  side is stale). Don't put prices back on the leg rows: every price then fans
  out to all of a coin's legs on both sides and the competing receiver
  processes deadlock (measured: ~170 waiting statements, `deadlock detected`).
  No volume: a gap is where to rest a maker order, not a taker fill. `sync`
  also deletes `ticker_price` rows of exchanges that are no longer started.
- `src/last-price/last-price.scheduler.ts` writes `last-price:<symbol>` to Redis
  every 5 minutes from Indodax's public ticker; the receiver reads it for
  USDT/IDR conversion.
- Migrations live in `apps/lister/migrations/`; generate them, don't hand-write.
- `drizzle-kit@1.0.0-rc.6` bumped the Postgres snapshot format to `10`, so the
  checked-in snapshots were rewritten once with `bunx drizzle-kit up` (schema
  unchanged: `drizzle-kit check` passes and `generate` reports "No schema
  changes"). Run `bunx drizzle-kit up` again after a further `drizzle-kit` bump
  before `db:generate`, or it refuses to read the old snapshots.

## Docker

`Dockerfile` has a default `runtime` target (runs `dist/index.js`) and a
`migrate` target (`drizzle-kit migrate`) used by `deploy.compose.yaml`.
