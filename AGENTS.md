# Arbitrator

Real-time crypto arbitrage dashboard: scrapes exchange catalogs, streams live
orderbooks, computes transfer/opportunity signals, and serves a server-rendered
htmx UI.

Bun workspace monorepo (`apps/*`, `packages/*`). Each workspace has its own
`AGENTS.md` — **read it before editing that workspace.**

## Quick map

| Path                             | Role                                                                      |
| -------------------------------- | ------------------------------------------------------------------------- |
| `apps/lister`                    | Source-of-truth API (`:3001`) + Postgres catalog + opportunities in Redis |
| `apps/sender`                    | Orchestrator (`:3002`) + worker threads streaming orderbooks to RabbitMQ  |
| `apps/receiver`                  | Sharded consumers that quote orderbooks into Redis                        |
| `apps/engine`                    | Best trade size and profit per route, from full books in Redis            |
| `apps/ui`                        | Server-rendered htmx UI (`:3000`)                                         |
| `apps/cmc-collector`             | CLI: CMC + Indodax/Pintu/Mobee/Pluang → lister catalog                    |
| `apps/chain-metadata-collector`  | CLI: exchange chain/withdraw/deposit state → lister                       |
| `apps/gate-proxy`, `apps/ticker` | Empty scaffolds, no code                                                  |
| `packages/contracts`             | Shared TypeBox schemas + RabbitMQ/Redis keys/topology                     |
| `packages/messaging`             | RabbitMQ publish/subscribe wrapper                                        |
| `packages/sdk`                   | Eden client to lister (`lister`), returns `{ data, error }`               |
| `packages/env-loader`            | Typed env (`env`) from zod schema, dev defaults                           |
| `packages/logger`                | Winston logger factory                                                    |
| `packages/elysia-kit`            | drizzle→Elysia schema converter + OpenAPI zod map                         |

## Data flow

1. Collectors (CLI) → `lister` HTTP → Postgres catalog (`exchange`,
   `cryptocurrency`, `chain`, `market`, `chain_link`, `app_settings`).
2. `ui` and `sender` read `lister`. Operator starts exchanges in UI.
3. `sender` reconciles desired subscriptions and spawns worker threads; each
   worker streams a venue orderbook and publishes `NormalizedOrderbookEvent` to
   RabbitMQ queue `arbitrator.orderbook.<exchange>`.
4. `receiver` shards by exchange, consumes queues and HSETs to Redis, by field
   `<exchangeId>:<cmcId>`: the full book (`orderbooks`), its best prices
   (`orderbook-best-prices`), and the IDR price at a volume target from settings
   (`opportunity-quotes`).
5. `engine` searches every route once a second on those books and writes best
   size and the trade at every fixed size to Redis `volume-signals`.
6. `lister` `POST /opportunity/sync` computes transfer legs from Postgres into
   Redis `opportunity-legs`; `GET /opportunity/volume` adds names to
   the engine's results; `GET /opportunity` is the old search on quotes.
7. `ui /signals` loads signals and streams updates over its WebSocket.
8. Every lister metadata mutation publishes `metadata.changed` to RabbitMQ;
   `sender` consumes it and reconciles.

## Commands (repo root)

```bash
bun install
bun run lint          # oxlint + anti-slop plugin (all errors)
bun run lint:fix
bun run format        # oxfmt
bun run typecheck     # bun --check (root)
bun test              # runs all workspace tests from root
docker compose up -d postgresql rabbitmq redis   # local infra
docker compose -f deploy.compose.yaml up -d --build   # prod-ish stack
```

Typecheck per workspace when iterating: `cd apps/<name> && bun run typecheck`
(not every workspace has a `typecheck` script; sender uses `bun check`).

## Conventions

- **Every app/package has its own `AGENTS.md`**; follow its rules.
- HTTP schemas are **TypeBox** (`typebox@1`, Elysia v2), validated with
  `Value.Check` / `Value.Parse` at boundaries (socket frames, JSON, REST).
  Zod only for env validation in `env-loader`.
- Env: read via `@arbitrator/env-loader` (`env`, `amqpUrl`, `listerUrl`,
  `senderUrl`) — never `process.env` directly. Bun loads only the `.env` in the
  app's own directory, so real apps need `apps/<name>/.env`; `compose.yaml` and
  `deploy.compose.yaml` read the root `.env`. Template: `.env.example`.
- Elysia v2: route options object comes **before** the handler:
  `.get(path, { query, body, response, detail }, handler)`.
- Shared third-party deps use `catalog:<name>` from root `package.json`; keep
  version bumps in catalogs, not leaf `package.json`.
- `verbatimModuleSyntax` + `noUncheckedIndexedAccess` are on: use `import type`
  and guard indexed access.
- Anti-slop lint rules: untrusted data narrowed by `Value.Check` first;
  `typeof` only inside `x is T` guards; casts need a `// SAFETY:` comment;
  untyped JSON is `JsonValue` (`@arbitrator/contracts`), not `unknown`.
- Builds compile standalone Bun executables to `dist/arbitrator-<app>`
  (`bun run build`; optional `--aot`, `--target=<bun-linux-...>` via
  `scripts/compile-target.ts`); run them in place, no `bun dist/*.js`.
- Local state: Postgres, RabbitMQ, Redis. `deploy.compose.yaml` publishes only
  nginx (80/443), proxies UI and `/rabbitmq/`; TLS certs in `infra/certs/`
  (`./scripts/local-certs.sh`).
- Don't commit unless asked.
