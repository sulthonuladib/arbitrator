# Elysia 2 migration (branch `elysia-2-migration`)

Migrate every oRPC surface to Elysia v2, document each service with OpenAPI, and
replace the oRPC client in `@arbitrator/sdk` with an Eden Treaty client.

## Versions and packaging

All Elysia v2 packages live in the **`elysia` catalog** in the root
`package.json`, so a version bump happens in one place:

| package                 | catalog entry | why                                                      |
| ----------------------- | ------------- | -------------------------------------------------------- |
| `elysia`                | `2.0.0-rc.9`  | core framework                                           |
| `@elysia/openapi`       | `2.0.0-rc.2`  | OpenAPI + Scalar UI (v2 rename of `@elysiajs/swagger`)   |
| `@elysia/cors`          | `2.0.0-rc.1`  | CORS (replaces the oRPC `CORSPlugin`)                    |
| `@elysia/static`        | `2.0.0-rc.0`  | ui `/public` assets                                      |
| `@elysia/server-timing` | `2.0.0-rc.0`  | ui server timing                                         |
| `@elysia/html`          | `2.0.0-rc.0`  | ui JSX (`@kitajs/html`)                                  |
| `@elysia/eden`          | `2.0.0-rc.2`  | Eden Treaty (v2 rename of `@elysiajs/eden`)              |
| `typebox`               | `^1.4.9`      | peer of `elysia`; unresolvable peer breaks **all** types |
| `exact-mirror`          | `^1.2.8`      | peer of `elysia`                                         |
| `openapi-types`         | `^12.1.3`     | peer of `@elysia/openapi`                                |

Consumers reference `catalog:elysia`, never a literal version. The old
`@elysiajs/*` packages and `@orpc/*` are not used anywhere after the migration.

> **Peer deps are not optional.** The v1 recommendation skipped `typebox` /
> `exact-mirror`; with v2 a missing peer makes Elysia's `.d.ts` degrade and every
> handler loses its parameter types (silently `any`). They are declared as real
> dependencies in `lister`, `sender`, `ui`.

## Elysia v2 syntax rules

1. **Route options come before the handler**: `app.get(path, options, handler)`.
   `app.get(path, handler, options)` is the v1 order and still compiles — but the
   handler then gets **no inference** (`query`/`body`/`params` become `any`) and
   Eden/OpenAPI see the wrong types. This is the single most common trap.
2. Schemas may be **zod 4** (`import { z } from "zod"`) or Elysia `t`. Use zod for
   everything that already has a zod schema (drizzle-zod); use `t.Numeric()` for
   path params that must be numbers (`params: t.Object({ id: t.Numeric() })`).
3. `detail: { summary, tags }` documents a route; `detail.hide: true` hides it.
4. `@elysia/openapi` is registered once per app:

    ```ts
    import { openapi } from "@elysia/openapi";
    import { z } from "zod";

    .use(
        openapi({
            documentation: { info: { title: "...", version: "..." } },
            mapJsonSchema: { zod: z.toJSONSchema },
        }),
    )
    ```

    `/openapi` serves the Scalar UI, `/openapi/json` the spec.

5. Status codes: set `set.status = 404` (v2 also exposes `status()` from
   `elysia`). Keep the existing HTTP semantics of each service.

## `apps/lister` — authoritative REST route map (port 3001)

oRPC procedures are replaced by these routes. Every consumer rewrite
(`sdk`, `ui`, `receiver`, `cmc-collector`,
`chain-metadata-collector`) must use exactly this shape.

| route                            | method | input                                                         | old procedure                                                       |
| -------------------------------- | ------ | ------------------------------------------------------------- | ------------------------------------------------------------------- |
| `/exchange`                      | GET    | query: exchange pagination                                    | `exchange.list`                                                     |
| `/exchange`                      | POST   | body: insert                                                  | `exchange.add`                                                      |
| `/exchange/:id`                  | GET    | params id                                                     | `exchange.findById`                                                 |
| `/exchange/:id/cryptocurrencies` | GET    | params id                                                     | `exchange.findByIdWithCryptocurrencies`                             |
| `/exchange/:id`                  | PATCH  | params id, body: update                                       | `exchange.update`                                                   |
| `/exchange/:id`                  | DELETE | params id                                                     | `exchange.remove`                                                   |
| `/cryptocurrency`                | GET    | query: coin pagination                                        | `cryptocurrency.list`                                               |
| `/cryptocurrency`                | POST   | body: insert                                                  | `cryptocurrency.add`                                                |
| `/cryptocurrency/:id`            | GET    | params id                                                     | `cryptocurrency.findById`                                           |
| `/cryptocurrency/:id/routes`     | GET    | params id                                                     | `cryptocurrency.routes`                                             |
| `/cryptocurrency/:id`            | PATCH  | params id, body: update                                       | `cryptocurrency.update`                                             |
| `/cryptocurrency/:id`            | DELETE | params id                                                     | `cryptocurrency.remove`                                             |
| `/market`                        | GET    | query: `exchangeId?`, `cryptocurrencyId?`                     | `market.list`                                                       |
| `/market/detailed`               | GET    | same query                                                    | `market.listDetailed`                                               |
| `/market/available-exchanges`    | GET    | query: exchange pagination + `cryptocurrencyId`               | `market.listAvailableExchanges`                                     |
| `/market/transferable-coins`     | POST   | body: `{ exchangeIds: number[] }`                             | `market.listTransferableCoins` (POST because the query is an array) |
| `/market/assign`                 | POST   | body: assign                                                  | `market.assign`                                                     |
| `/market/unassign`               | POST   | body: `{ exchangeId, cryptocurrencyId }`                      | `market.unassign`                                                   |
| `/market`                        | PATCH  | body: update payload (keyed by exchangeId + cryptocurrencyId) | `market.update`                                                     |
| `/market/:id`                    | GET    | params id                                                     | `market.findById`                                                   |
| `/chain-link`                    | GET    | query: `marketId?`, `chainId?`                                | `chainLink.list`                                                    |
| `/chain-link/detailed`           | GET    | same query                                                    | `chainLink.listDetailed`                                            |
| `/chain-link/available-chains`   | GET    | query: chain pagination + `marketId`                          | `chainLink.listAvailableChains`                                     |
| `/chain-link`                    | POST   | body: insert                                                  | `chainLink.add`                                                     |
| `/chain-link/:id`                | GET    | params id                                                     | `chainLink.findById`                                                |
| `/chain-link/:id`                | PATCH  | params id, body: update                                       | `chainLink.update`                                                  |
| `/chain-link/:id`                | DELETE | params id                                                     | `chainLink.remove`                                                  |
| `/chain`                         | GET    | query: chain pagination                                       | `chain.list`                                                        |
| `/chain`                         | POST   | body: insert                                                  | `chain.add`                                                         |
| `/chain/:id`                     | GET    | params id                                                     | `chain.findById`                                                    |
| `/chain/:id`                     | PATCH  | params id, body: update                                       | `chain.update`                                                      |
| `/chain/:id`                     | DELETE | params id                                                     | `chain.remove`                                                      |
| `/opportunity`                   | GET    | query: `orderBy`, `order`                                     | `opportunity.list`                                                  |
| `/opportunity/sync`              | POST   | body: `{ exchangeIds }`                                       | `opportunity.sync`                                                  |
| `/last-price/:symbol`            | GET    | params symbol                                                 | `lastPrice.get`                                                     |
| `/utility/ping`                  | GET    | —                                                             | `utility.ping`                                                      |
| `/utility/clear-database`        | POST   | —                                                             | `utility.clearDatabase` (dev only, `detail.hide: true`)             |

Static segments (`/market/detailed`) must be registered **before** the
dynamic `/market/:id` sibling so they win the match.

Behaviour that must survive the rewrite:

- `publishMetadataChanged({...})` on every mutation (see `apps/lister/AGENTS.md`),
  unchanged.
- oRPC `ORPCError("NOT_FOUND" | "CONFLICT" | "INTERNAL_SERVER_ERROR", { message })`
  becomes a real HTTP status (`set.status = 404 | 409 | 500`) returning
  `{ message }`. Keep the messages.
- CORS on `:3001` stays open (`@elysia/cors`).
- `startLastPriceScheduler()` still starts from `src/index.ts`.

Files: domain modules (`<entity>.ts`, `<entity>.sql.ts`, `<entity>.schema.ts`) are
**untouched**. `<entity>.router.ts` becomes `<entity>.route.ts` exporting an
Elysia instance; `src/app.ts` aggregates them and exports `app` + `App`;
`src/index.ts` only listens and starts the scheduler. `package.json` export `.`
becomes `./src/app.ts`.

## `@arbitrator/sdk` — Eden client

```ts
import type { App } from "@arbitrator/lister/app";
import { treaty } from "@elysia/eden";

export const lister = treaty<App>(env.LISTER_URL);
```

- Export the concrete treaty client (no generic proxy, no `createSafeClient`).
- Every call returns `{ data, error }`; `data` is `null` when `error` is set and
  `error` is `null` on success.
- No tuple (`[error, data]`) API anymore — call sites must be updated.
- `App` type comes from the lister app instance, so new lister routes appear in
  the SDK with no codegen. Both sides must resolve the same `elysia` copy.

Eden call shapes used by the migration:

```ts
await lister.exchange.get({ query: { limit: -1 } }); // list
await lister.exchange.post({ name, slug, logo, ... }); // create
await lister.exchange({ id }).get(); // findById
await lister.exchange({ id })["cryptocurrencies"].get(); // detail
await lister.exchange({ id }).patch({ name }); // update
await lister.exchange({ id }).delete(); // remove
await lister.market.detailed.get({ query: { exchangeId: 1 } });
await lister.market["available-exchanges"].get({ query: { cryptocurrencyId: 3 } });
await lister.market["transferable-coins"].post({ exchangeIds: [1, 2] });
await lister.market.assign.post({ exchangeId, cryptocurrencyId });
await lister.market.unassign.post({ exchangeId, cryptocurrencyId });
await lister.market.patch({ exchangeId, cryptocurrencyId, tradeEnabled });
await lister["chain-link"].get({ query: { marketId } });
await lister["chain-link"].detailed.get({ query: { marketId } });
await lister["chain-link"]["available-chains"].get({ query: { marketId } });
await lister.chain.get({ query: { limit: -1 } });
await lister.chain.post({ name, code });
await lister.chain({ id }).patch({ name });
await lister.opportunity.get({ query: { orderBy, order } });
await lister.opportunity.sync.post({ exchangeIds });
await lister["last-price"]({ symbol }).get();
await lister.utility.ping.get();
```

## `apps/sender` — Elysia v2 (port 3002)

Already Elysia 1.4. Upgrade only:

- options-before-handler for `post`/`get`/`ws`.
- register `@elysia/openapi` with `documentation.info` (title "Arbitrator
  Sender", version from `apps/sender/package.json` if cheap, `detail.tags`:
  `orchestrator`, `workers`, `events`).
- keep the WS stream (`/exchanges/ws`) behaviour byte-for-byte: snapshot on open,
  `status` pushes, unsubscribe on close.
- keep response schemas — now TypeBox (`typebox@1`) taken straight from
  `@arbitrator/contracts`, so `openapi()` needs no `mapJsonSchema` — and the 501
  `{ message }` body.
- routes unchanged otherwise.
- `src/index.ts` exports `app` (named + default) and gates `app.listen` behind
  `inAotBuild()`; the SDK client is decorated by `src/plugins/lister.ts`, not
  imported inside handlers.

## `apps/ui` — Elysia v2 + Eden (port 3000)

- `@elysiajs/{html,static,server-timing}` → `@elysia/{html,static,server-timing}`;
  `@elysiajs/eden` → `@elysia/eden`.
- `@gtramontina.com/elysia-htmx` has `peerDependencies: elysia ^1.0.0` and is
  dropped: vendor a small plugin at `src/plugins/htmx.ts` that exposes `hx`
  (`request`, `boosted`, `isHTMX`, `currentURL`, `target`, `trigger`,
  `triggerName`, `prompt`, plus `redirect`, `pushURL`, `replaceURL`, `refresh`,
  `reswap`, `retarget`, `reselect`, `triggerEvent`, `stopPolling`) on the context
  via `derive`, with `set.headers["HX-*"]` mutations. Controllers only need
  `.use(htmx())` to keep working.
- options-before-handler everywhere; `onError` keeps the two-parameter form (it
  gained properties in v2 — keep `{ code, error, request, set }`).
- `sender.client.ts` uses `treaty<App>` from `@elysia/eden`.
- `plugins/clients.ts` decorates `lister` (from `@arbitrator/sdk`) and `sender`
  (treaty) as today; handlers read them from context.
- `listerClient.x.list(...)` → `lister.x.get({ query })`; tuple results →
  `{ data, error }`. Keep the htmx error semantics (`HX-Reswap: none`,
  `make-toast`) intact.
- add `@elysia/openapi` (title "Arbitrator UI") so the htmx routes are
  discoverable; exclude `/public/*` assets from the document.

## Consumers to update (no Elysia, only the SDK shape)

`apps/receiver`, `apps/cmc-collector`,
`apps/chain-metadata-collector`: replace tuple destructuring with
`{ data, error }`, use the route map above, keep the console/throw behaviour and
the existing domain logic.

## Definition of done

- `grep -rn "orpc\|@elysiajs/" apps packages --include=*.ts --include=*.json`
  finds nothing.
- Root `package.json` catalogs: no `@orpc/*`, `@elysiajs/*` entries.
- Per package typecheck (from that package/app directory):
  `bunx tsc -p tsconfig.json --noEmit` (root `bunx tsc -p apps/sender/tsconfig.app.json --noEmit`
  for sender), `bun --check` where a `typecheck` script exists.
- Tests: `bun test apps/sender/src/orchestrator` and
  `bun test` in `apps/chain-metadata-collector` pass.
- `bun run lint` and `bun run format` clean.
- Runtime smoke: lister `curl localhost:3001/openapi/json`, sender
  `curl localhost:3002/openapi/json`, ui `curl localhost:3000/openapi/json`
  (details hidden or tagged, assets excluded).

---

## Gotchas found while migrating (read before touching this code)

1. **Handler-first routes silently lose types.** `.get(path, handler, options)`
   still compiles, but `query`/`body`/`params` become `any`, OpenAPI renders the
   options object as the response, and Eden types are garbage. Always
   `(path, options, handler)`.
2. **Never `z.coerce` in an output schema.** Elysia types a standard-schema
   response from the schema's **input** side. `z.coerce.number()` has an
   `unknown` input, so `meta.items` reaches every Eden client as `unknown`
   (that is why `paginationMetadataSchema` uses plain `z.number()`; coerce only
   request bodies/queries).
3. **`mapJsonSchema` needs the date override.** Plain `{ zod: z.toJSONSchema }`
   drops the whole response document when it meets `z.date()`. Use
   `openapiZodMap` from `@arbitrator/elysia-kit`.
4. **`exclude: { staticFile: true }` is not enough** to hide plugin-registered
   static routes in this RC — exclude the prefix explicitly:
   `exclude: { staticFile: true, paths: ["/public", /^\/public\//] }`.
5. **`@elysia/html` breaks type inference in this RC.** A single
   `.use(html())` turns every later handler's context into `any`. The UI does
   not use it: `BaseLayout` emits `<!DOCTYPE html>` and `main.ts` sets the HTML
   content-type (skipping `/public/*` so CSS/JS keep their own type).
6. **`onError` has no `code`.** The catch-all context is
   `{ error, request, set, … }`; the token lives on `error.code`:
   `not-found`, `validation`, `parse`, `internal-server-error`.
7. **`.on("request", handler)` is gone** — use `.onRequest(handler)`
   (likewise `onAfterResponse`, …). Lifecycle hooks otherwise keep their `on`
   prefix.
8. **`.ws()` needs the provider**: `.use(websocket())` from
   `elysia/websocket`, options `websocket: { perMessageDeflate: true }`.
9. **Eden rejects; it does not return error tuples.** Any fire-and-forget call
   (`void runReconcile()`, `onStart`) must `.catch()`, or an unreachable lister
   becomes an unhandled rejection that kills the process.
10. **Peer deps matter.** Without `typebox`, `exact-mirror` and `openapi-types`
    installed next to `elysia`, the `.d.ts` degrades and _every_ handler loses
    its parameter types. They are part of the `elysia` catalog.
11. **`@arbitrator/contracts` is TypeBox, not zod.** The package imports
    `{ Type as t }` from `typebox` (framework-free) and Elysia accepts those
    objects directly. Call sites use `Value.Check` / `Value.Parse` from
    `typebox/value`; `Value.Check` enforces `format`, so `date-time` stays
    strict. Using `elysia`'s `t` inside `packages/contracts` would drag the
    framework into every consumer — don't.
12. **`.use(websocket())` breaks the bun AOT plugin in this RC.** Building an
    app that registers the WebSocket capability with
    `aot("./src/index.ts")` throws a bare `Bundle failed` (with
    `ELYSIA_AOT_VERBOSE=1` the validators are captured fine first). Plain
    `bun build --target=bun` bundles. The sender keeps the WS route, so its
    AOT build stays blocked until this is fixed upstream.

## Shared package

`packages/elysia-kit` (`@arbitrator/elysia-kit`) holds the zod → OpenAPI mapper
and anything else that must stay identical across services. Services keep their
own OpenAPI title/tags in `src/app.ts`.

---

## TypeBox, AOT and Elysia idioms (second pass)

The first pass kept the zod schemas and only moved the transport. The second
pass makes the services native Elysia v2: TypeBox schemas, ahead-of-time
compiled routes, and resources as plugins.

### Schemas: drizzle → TypeBox

- `drizzle-typebox` + `toElysiaSchema()` (`@arbitrator/elysia-kit`) turn a
  drizzle table into an Elysia `t` schema. `drizzle-typebox` still emits
  TypeBox 0.34 objects, which Elysia v2 rejects at registration —
  `toElysiaSchema` is the bridge (dates → ISO strings, `anyOf` → unions,
  integer bounds preserved so query strings coerce, non-required → optional).
- Composition is TypeBox's static helpers: `t.Omit`, `t.Pick`, `t.Partial`,
  `t.Intersect`. Schemas are plain objects; there are no `.omit()` methods.
- Types are `Static<typeof schema>` from `typebox` (v1), never `z.infer`.
- zod remains only for env validation (`@arbitrator/env-loader`).

### AOT

`apps/{lister,sender,ui}/build.ts` build through `elysia/plugin/aot/bun`. The
plugin evaluates the entry at build time and emits precompiled handlers, so the
server does no per-route JIT compilation:

- the entry must **export** the app (`export { app }` / `export default app`);
- everything with import-time side effects is guarded with `inAotBuild()`:
  `listen()`, `startLastPriceScheduler()`, the orchestrator bootstrap, the UI
  asset bundling;
- Dockerfiles build with `bun run build`; the output is now a compiled
  executable (see "`bun build --compile` — adopted for packaging" below).

#### The rc.0 patch is gone

`elysia@2.0.0-rc.0`'s AOT plugin could not build these apps unpatched, so the
repo carried `patches/elysia@2.0.0-rc.0.patch` (via `patchedDependencies`) for
three bugs in the **default** `strip: 'auto'` path:

1. `dist/plugin/aot/core.mjs` — the `cookie/crypto.mjs` stub only exported
   `resolvePendingCookie`, but `ws/route.mjs` and `compile/handler/descriptor.mjs`
   import `hasSyncHmac`, so any app using `websocket()` failed to bundle with
   `No matching export … hasSyncHmac`.
2. `dist/cookie/error.mjs` — `InvalidCookie` eagerly extended `ElysiaError`, and
   once stubs reshuffled the module graph Bun emitted `cookie/error.mjs` before
   `error.mjs`, so the bundle died at startup with `The superclass is not a
   constructor`.
3. `dist/plugin/aot/core.mjs` (`planFromReport`) — the stub plan computed
   `cookie = jit && !aliases.has("cc") && !wsCookie`, which stripped the cookie jar
   even for WS apps that need it at request time.

All three are fixed in `elysia@2.0.0-rc.6`: the stub now exports `hasSyncHmac`,
`InvalidCookie` re-exports from `error.mjs`, and the plan consults
`evidence.wsCookie` / `~config.cookie.sign` instead of blanket-stripping on
`hasWS`. The patch file and the `patchedDependencies` entry are deleted; all three
AOT apps build and boot unpatched (verified by booting the bundles and opening
sender's `/exchanges/ws`). Two further rc.0-era workarounds were re-tested and
are kept only as belt-and-braces: response-schema `t.Union` and `t.Encode` codecs
both work in an rc.6 AOT bundle now.

If a patch is needed again, keep it temporary: `bun patch elysia@<version>` → edit
→ `bun patch --commit node_modules/elysia`. Never hand-edit `node_modules` — bun
hardlinks the store to `~/.bun/install/cache`, so an in-place edit silently
patches the cache too.

### Measured (rc.6, unpatched)

A/B on the same machine, medians of 3 × 8 s autocannon runs (`-c 128`), bun
1.4.5, before/after the dependency bump (lister rebuilt for each side).
`startup` is spawn → first 200, `RSS` is process RSS at start → after load.

| build            | startup | RSS          | rps (`/exchange?limit=10`) |
| ---------------- | ------- | ------------ | -------------------------- |
| rc.0 AOT         | 230 ms  | 112 → 187 MB | 10 775                     |
| rc.0 from source | 344 ms  | 145 → 220 MB | 9 840                      |
| rc.6 AOT         | 243 ms  | 113 → 189 MB | 10 640                     |
| rc.6 from source | 364 ms  | 146 → 216 MB | 10 745                     |

Throughput on a DB-bound route is flat (the query dominates; run-to-run spread is
±6%). What the bump buys is bundle-time and boot behaviour, not request speed:
rc.6 emits a slightly larger bundle (rc.0 4.93 MB → rc.6 5.02 MB, +1.9%) at the
same build cost (542 ms → 490 ms).

AOT vs source on the same rc.6 tree is the win worth keeping: startup **−33%**,
RSS at start **−23%**, throughput unchanged. On a synthetic 200-route app with
distinct 5-field schemas (`.bench/synthetic`), build-time compilation cuts
startup **116 ms → 46 ms** and RSS **62 → 45 MB**; steady-state rps is the same
(120k), because AOT moves compilation, not dispatch, out of the request path.

Earlier rc.0 measurement of the same trade-off (`strip: 'auto'` vs
`strip: false`) for the record:

| app    | startup             | RSS        | rps                   | bundle         |
| ------ | ------------------- | ---------- | --------------------- | -------------- |
| lister | 207 ms → **194 ms** | 89 → 92 MB | 89.5k → 80.1k (noise) | 4.80 → 4.69 MB |
| sender | 89 ms → **85 ms**   | 54 → 54 MB | 82.8k → 82.1k         | 1.9 MB         |
| ui     | 101 ms → **100 ms** | 56 → 56 MB | 4.0k → 4.4k           | 2.6 MB         |

Versus running from source (the pre-AOT baseline) the win is startup and memory:
lister 308 ms → 194 ms and 124 MB → 92 MB; sender 174 ms → 85 ms and 72 MB → 54 MB;
ui 235 ms → 100 ms and 100 MB → 56 MB. DB-bound routes are unchanged
(`/exchange` p50 ~1.1 ms) — AOT removes framework overhead, not query time.

- no network happens at build time: env has dev defaults and the Postgres/AMQP
  clients are created lazily;
- Dockerfiles build with `bun run build`; the output is now a compiled
  executable (see "`bun build --compile` — adopted for packaging" below).

#### AOT options we don't set (rc.6)

`aot()` grew options in the rc series; all of them default to the right thing for
us, so the builds only pass `target: 'bun'`:

| option       | default  | why we leave it                                                                                                                                |
| ------------ | -------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `strip`      | `'auto'` | drops the handler-JIT graph only when the replay proves no route needs it                                                                      |
| `production` | `true`   | bakes `isProduction()` as `true`; our runtime images set `NODE_ENV=production` anyway — set it to `false` if a bundle must keep dev error text |
| `treeShake`  | `true`   | rewrites `t` imports to `elysia/type` so unused constructors drop                                                                              |
| `lazy`       | auto     | groups validators into thunks; auto picks a group size from route count                                                                        |
| `verbose`    | env      | `ELYSIA_AOT_VERBOSE=1` prints per-route detail for sealed codec slots                                                                          |

Build-time warnings are expected and harmless: `N sealed validator slots carry a
coercion/codec schema; 422 error details will be coarse` — our routes answer
`{ message }` on 422, so a coarser `expected` detail costs nothing.

#### Bun's native AOT compiler (`bun compile`) — measured, not adopted

Bun 1.4 added its own ahead-of-time compiler (`bun compile` =
`bun build --compile --aot`): it type checks the program and emits machine code
into a copy of the Bun runtime, so there is no interpreter, JIT or profiling data
at run time. It stacks with Elysia's AOT — Elysia's plugin removes the runtime
`new Function` codegen that `bun compile` would otherwise have to interpret.

Measured on lister, both layers vs Elysia-AOT only (medians of 3 runs, same
machine, `/exchange?limit=10`):

| build                              | startup | RSS          | rps    | p99   | binary |
| ---------------------------------- | ------- | ------------ | ------ | ----- | ------ |
| `elysia` AOT → `bun dist/index.js` | 254 ms  | 113 → 184 MB | 12 506 | 20 ms | 4.9 MB |
| `elysia` AOT + `bun compile --aot` | 236 ms  | 125 → 193 MB | 11 814 | 20 ms | 114 MB |

Synthetic 200-route app: 46 ms / 45 → 57 MB / 120k rps bundled vs
47 ms / 61 → 72 MB / 118k rps compiled. Net: no win for these services — they
are DB/broker-bound, and the compiled image is 23× larger with slightly higher
RSS. Stay on `bun dist/index.js` and keep `oven/bun:slim` in the runtime stage.
Worth revisiting only for CPU-bound typed code, where `--aot-order` (PGO for cold
start) also applies. `apps/receiver` already builds with `compile: true`, which is
Bun's older bytecode-embedding mode, not `aot`.

#### `bun build --compile` — adopted; native AOT on Bun canary

Every app's `build.ts` compiles a standalone executable
(`scripts/compile-target.ts`), named `dist/arbitrator-<app>`. Plain `compile`
embeds the bundle for the JIT: a packaging change (no bun or node_modules at
runtime), not a speed-up. On Bun 1.5.0-canary.1, `--aot` (`compile.aot`)
compiles to machine code instead; it cannot cross-compile, so the Dockerfiles
build on `oven/bun:canary-alpine` (native musl) and run on plain `alpine` with
`libstdc++`/`libgcc`. Healthchecks use BusyBox `wget` instead of `bun -e`.

| app      | 1.4.5 plain | canary plain | canary `--aot` (glibc / musl) |
| -------- | ----------- | ------------ | ----------------------------- |
| lister   | 103 MB      | 157 MB       | 87 / 83 MB                    |
| sender   | 121 MB      | 175 MB       | 90 / — MB (after the fixes)   |
| ui       | 101 MB      | 155 MB       | 85 / 82 MB                    |
| receiver | 100 MB      | 154 MB       | 82 / 78 MB                    |

AOT type-checks and statically analyses the program. The sender needed two
fixes. Its worker URLs were built from a variable (`new Worker(adapter.workerFile)`,
TS100082 "can't tell which file this Worker starts from"): each adapter now has
a `createWorker` with literal paths (`orchestrator/registry.ts`; a string path
when compiled, a `new URL(…, import.meta.url)` from source, since no single form
loads in source, plain compile and AOT). And the vendored
`mexc-websocket-proto/gen` `Exact` type failed AOT's checker (TS2344/TS2536,
then TS2345 in the nested `fromPartial` calls): it is simplified to the plain
partial type, which only drops an excess-key check on `create`/`fromPartial`
that nothing here calls. All 14 workers run on the AOT sender.

Dependency bump alongside (elysia rc.6 → rc.9, eden/openapi rc.2, typebox
1.4.9, zod 4.6.7, amqplib 2.4.4, exchange SDKs, oxfmt 0.82): no code changes
needed; Elysia publishes no rc.7–rc.9 notes, so it was verified by typecheck,
tests, AOT builds and a live run. oxlint stops at 1.96.0: 1.97.0 crashes the
vendored anti-slop `padding-line-between-statements` rule (see its
`UPSTREAM.md`). A compiled receiver
detects itself by `import.meta.path` starting with `/$bunfs/` (`--aot` keeps
`.ts` module names, so the suffix is not a signal).

### Resources are plugins

| app    | plugin               | decorates                                        |
| ------ | -------------------- | ------------------------------------------------ |
| lister | `databasePlugin`     | `db` (drizzle handle)                            |
| lister | `eventsPlugin`       | `events.publishMetadataChanged`                  |
| sender | `orchestratorPlugin` | `orchestrator`                                   |
| sender | `eventsPlugin`       | `metadata.changed` consumer (`onStart`/`onStop`) |
| sender | `listerPlugin`       | `lister` (Eden client)                           |
| ui     | `clientsPlugin`      | `lister` + `sender` clients                      |

Handlers read resources from context (`({ db, events })`) instead of importing
singletons. Domain/repository modules (`core/<entity>/<entity>.ts`, worker
adapters) stay framework-free — they are not Elysia code.
