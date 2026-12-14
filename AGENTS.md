# AGENTS.md

never commit unless i told to.

Bun workspace monorepo (`apps/*`, `packages/*`). No turbo/nx/task runner — the
root `package.json` scripts are the whole build system.

**Every app and package has its own `AGENTS.md`. Read it before changing code
there.** This root file covers only cross-cutting facts.

## Environment

- `bun install` from the repo root installs every workspace.
- Env comes from `.env` files, not direnv. Bun loads only the `.env` in each
  app's own directory (no walk-up), so every real app has `apps/<name>/.env`;
  `docker compose` reads the root `.env`. `.envrc` is being retired.
- Read env through `@arbitrator/env-loader` (`env`), never `process.env` /
  `Bun.env` directly. Template: repo-root `.env.example`.
- The Docker builders use Bun **canary** (`oven/bun:canary-alpine`, a moving
  tag; pin a digest for reproducible builds). Locally, `bun upgrade --canary` /
  `bun upgrade --stable` switches the toolchain.
- Root `README.md` is a stub — not a source of truth.

## Commands

- **Typecheck per app/package, not from the root.** `cd apps/<name>` (or
  `packages/<name>`) and run its own `typecheck` script; not every package has
  one. The root `typecheck` script exists but is not the workflow.
- Sender-only check (excludes legacy workers):
  `bunx tsc -p apps/sender/tsconfig.app.json --noEmit`.
- Tests: `bun test apps/sender/src/orchestrator` (orchestrator pool + reconcile)
  and `bun test` in `apps/chain-metadata-collector` (pure chain normalization)
  and `apps/cmc-collector` (Indodax + Pintu normalization, non-CMC coin
  resolution and symbol generation). Plain `bun test` from the repo root runs
  every suite;
  that only works because root `tsconfig.json` pins
  `jsxImportSource: "@kitajs/html"` — without it the ui `.tsx` tests load with
  the React pragma and die on `Cannot find module 'react/jsx-runtime'`, which
  the repo does not depend on.
- Local infra: `docker compose up -d postgresql rabbitmq redis`.
- Prod-ish stack: `docker compose -f deploy.compose.yaml up --build`
  (nginx is the only published service, `https://<LOCAL_DOMAIN>`).
- Run a CLI against the deploy stack: `docker compose -f deploy.compose.yaml run --rm -T --no-deps --workdir /app/apps/cmc-collector tools bun run indodax`
  (build the profile-gated image once with `docker compose -f deploy.compose.yaml build tools`).

Run lint → typecheck (in the changed app/package) → test before declaring work
done.

- Lint is `oxlint` plus the vendored **anti-slop** ruleset
  (`tools/oxlint/anti-slop/`, loaded via `jsPlugins` in `.oxlintrc.json`;
  provenance in its `UPSTREAM.md`). `oxlint` and `@oxlint/plugins` must stay
  pinned to the **same exact** version. Every rule is an error and the repo is
  clean. Untrusted data (JSON, socket frames, worker messages, REST bodies) is
  checked at the boundary with a TypeBox schema + `Value.Check`, which narrows
  it; `typeof` is only allowed inside `x is T` type guards; a cast needs a
  `// SAFETY:` comment stating the invariant that makes it true; untyped JSON is
  `JsonValue` (`@arbitrator/contracts`), never `unknown`/`Record<string,
  unknown>`; computed-key lookups use a `Map`. Order after a big change:
  `bun run lint:fix`, `bun run format`, `bun run lint`.

## Repo map

- `apps/lister` — source of truth. Elysia v2 API `:3001` (OpenAPI at
  `/openapi`), Postgres/drizzle for the catalog; opportunities (legs + quotes)
  live in Redis.
- `apps/sender` — orchestrator + worker pool. Elysia v2 `:3002` (OpenAPI at
  `/openapi`). Orderbook workers per venue: binance, bitget, bybit, gate,
  indodax, kucoin, lbank, mexc, mobee, okx, pintu, pluang, reku, tokocrypto.
- `apps/receiver` — RabbitMQ orderbook consumer: one worker per CPU, sharded by
  exchange, writing per-venue quotes to Redis (no database).
- `apps/ui` — server-rendered htmx app `:3000` (Elysia v2).
- `apps/cmc-collector` — CMC scrape/import CLI, plus an Indodax-only live scan
  (`bun run indodax`) for listings, trade and chain maintenance state, a Pintu
  Pro scan (`bun run pintu`) that resolves CMC-less tickers against lister, a
  Mobee scan (`bun run mobee`, IDR pairs resolved by CMC slug), a Pluang scan
  (`bun run pluang`, IDR pairs resolved by the CMC slug its catalogue carries),
  and the generator for the sender's Indodax websocket pair table
  (`bun run indodax:symbols`). Tokocrypto is a plain CMC IDR target (its CMC
  `baseSymbol` is the exchange ticker), not a dedicated scan.
- `apps/chain-metadata-collector` — per-exchange coin/chain crawl → lister chains
  and chain links.
- `apps/{ticker,gate-proxy}` — empty scaffolds.
- `packages/contracts` — shared zod schemas + RabbitMQ topology.
- `packages/messaging` — shared RabbitMQ publish/subscribe.
- `packages/logger` — winston factory.
- `packages/sdk` — Eden Treaty client to lister (exports `lister`; every call
  returns `{ data, error }`).
- `packages/env-loader` — typed env surface (zod schema with dev defaults).
- `packages/elysia-kit` — shared Elysia v2 wiring (the zod → OpenAPI schema
  mapper used by every service).

## Dependencies and bun catalogs

- Shared third-party deps use `catalog:<name>` from `workspaces.catalogs` in the
  root `package.json`. Catalogs: `core`, `elysia`, `tools`, `sdk`, `types`.
- **Everything Elysia lives in the `elysia` catalog** (`elysia`, `@elysia/*`,
  plus the `typebox` / `exact-mirror` / `openapi-types` peers). Bump the version
  there, never in a leaf `package.json`.
- **HTTP schemas are TypeBox, not zod.** `typebox` (v1, what `t` is built from)
  is the catalog entry Elysia validates with; drizzle tables are turned into
  schemas with `drizzle-typebox` + `toElysiaSchema()` (`@arbitrator/elysia-kit`).
  `drizzle-typebox` still emits TypeBox 0.34 shapes, hence the converter — never
  pass its output straight to a route.
- zod stays only where it is not an HTTP schema (env validation), and is
  reachable through `catalog:core`.
- **If a package could be reused by another app or package, add it to a catalog
  and reference `catalog:<name>` instead of pinning a version in the leaf
  `package.json`.** (Debt example: `apps/sender` pins `binance`, `bitget-api`,
  `kucoin-api`, … directly even though the `sdk` catalog defines them.)

## Cross-cutting gotchas

- `verbatimModuleSyntax` and `noUncheckedIndexedAccess` are on: use `import
  type`, and guard or `!` indexed access.
- Cross-package imports resolve through `tsconfig.base.json` `paths`, not only
  `package.json` exports. `@arbitrator/lister/*` → `apps/lister/src/*`, so deep
  imports like `@arbitrator/lister/core/opportunity/opportunity` work even though
  they are absent from `apps/lister/package.json` exports.
- Builds compile **standalone executables** (`Bun.build({ compile })`) into
  `dist/arbitrator-<app>`: run them in place (`./dist/arbitrator-lister`), no `bun dist/*.js`. The
  target is the build host unless `--target=bun-linux-<arch>-musl`; `--aot`
  (Bun canary, experimental) compiles to machine code, host only
  (`scripts/compile-target.ts`). The Dockerfiles build on
  `oven/bun:canary-alpine` (native musl) with `--aot` for all four apps and run
  on plain `alpine` with only `libstdc++`/`libgcc`. `bun run dev` still runs the TypeScript source.
  `apps/{lister,sender,ui}/build.ts` run the build through
  `elysia/plugin/aot/bun`, so routes are compiled ahead of time: no per-route
  JIT on the first request. Anything with import-time side effects (listen,
  schedulers, asset bundling, broker connections) must be guarded with
  `inAotBuild()` from `elysia`, and the entry must export `app`.
- **No `patches/` patch is applied right now.** `elysia@2.0.0-rc.9` builds all
  three AOT apps unpatched (rc.6 was the first that did); the rc.0 patch (cookie stub `hasSyncHmac`,
  `InvalidCookie` module order, cookie stripping on WS apps) was deleted when
  rc.6 fixed all three. If a patch is needed again, keep it temporary: fix the
  version in the `elysia` catalog, `bun patch elysia@<version>` then
  `bun patch --commit node_modules/elysia`, re-run the three builds, and delete
  it on the next release. Never hand-edit `node_modules` — bun hardlinks it to
  `~/.bun/install/cache`.
- Elysia resources are **plugins, not module imports**: `databasePlugin` and
  `eventsPlugin` (lister), `orchestratorPlugin`/`eventsPlugin`/`listerPlugin`
  (sender), `clientsPlugin` (ui) decorate the context. Handlers read `db`,
  `events`, `lister` from context; domain/repository modules stay plain.
- Never hardcode a RabbitMQ routing key or queue name — import from
  `@arbitrator/contracts`.
- Data-plane rule (ADR 0002): worker `postMessage` carries **control only**;
  orderbook data goes through RabbitMQ.
- Reconcile is desired-state and idempotent (ADR 0001): recompute desired state
  and diff; never apply an event diff directly.

## Reference docs

- `docs/elysia-2-migration.md` — Elysia v2 conventions, lister REST route map,
  Eden call shapes. Read it before touching any HTTP surface.

- `docs/transfer-orchestration.md` — feature design + task tracker.
- `docs/adr/0001-desired-state-reconciliation.md`, `0002-worker-control-vs-data-plane.md`.
- `docs/architecture/` — C4 model (`model.c4`), runtime sequences (`flows.md`),
  and the generated RabbitMQ topology. `bun run arch:validate` before merging a
  model change; `bun run arch:topology` after touching `messaging.ts`.
- `apps/ui/UI_GUIDE.md`, `infra/nginx/README.md`.
