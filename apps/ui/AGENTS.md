# apps/ui

Server-rendered htmx app on `:3000`. Elysia v2 + `@kitajs/html` JSX, Tailwind v4

- daisyUI 5, htmx 4 (vendored plugin). Reads lister (Eden via `@arbitrator/sdk`)
  and sender (Eden treaty) and renders management pages, signals, workers,
  analytics, and settings. OpenAPI at `/openapi`.

## Run

```bash
bun run dev             # bun run --watch src/main.ts (bundles assets on boot)
bun run dev:tailwind    # tailwind watch only
bun run build:tailwind  # regenerate public/css/styles.css once
bun run build           # bundle assets + compile dist/arbitrator-ui
bun run typecheck       # bun --check
bun run test:browser    # Playwright keyboard/history test
bun test                # controller/page unit tests
```

## Structure

```
src/main.ts               Elysia app: htmx plugin, static /public, error handling,
                          controllers, listen unless AOT build
src/controllers/*.tsx     routes + htmx fragments per page; index.ts re-exports
src/views/pages/*.tsx     full-page content + data loading
src/views/components/*    rows, modals, dropdowns, SignalCard, icons, etc.
src/helpers/BaseLayout.tsx   document shell (drawer, navbar, toasts)
src/plugins/clients.ts    decorates `lister` + `sender` clients
src/plugins/htmx.ts       vendored htmx plugin (`hx` context helpers)
src/sender.client.ts      Eden client for sender (typed from sender App)
src/sender-stream.ts      fans sender WS status to subscribers
src/bundler.ts            bundles Tailwind + assets into public/
assets/styles/styles.css  Tailwind source
assets/{lib,scripts}/*    browser entrypoints → public/dist
public/audio/*            signal alarm clips
```

## Routes

Pages: `/` → `/home`, `/coins` (+ `/:id/edit-modal`, `/:id/edit`, `/:id/routes`,
`/:id` patch), `/coins/:id/assignment` (+ nested assign/assignments/chains),
`/markets` (create/edit/patch + `/:id/edit-modal`), `/chain` (same pattern),
`/workers` (+ `/list`, `/reconcile`, `/:slug/start|stop`, batch forms),
`/signals` + WS `/signals/ws`, `/workers/ws`, `/analytics`, `/settings`
(+ `/settings/panel`, `/settings/routing`), `/not-found`,
`/internal-server-error`, dev `/testing/notification-toast`.

## Non-obvious rules

- **Generated assets:** `public/css/` and `public/dist/` are gitignored build
  output — never hand-edit. Edit `assets/styles/styles.css` or `assets/scripts`.
  `bun run dev` / `build` regenerate them; Dockerfile runs `build`. Runtime
  `--cluster` skips the runtime bundle step.
- Controllers get clients from handler context (`clientsPlugin`); don't import
  `lister`/`senderClient` directly inside handlers.
- Don't use `@elysia/html` (breaks Elysia v2 route typing); `BaseLayout` emits
  doctype and `main.ts` sets HTML content-type except `/public/*`.
- htmx errors are deliberate: htmx 5xx returns real 5xx with `HX-Reswap: none`
  and a `make-toast` trigger; don't turn it into a redirect. Full-page
  navigation errors redirect to error pages.
- daisyUI has all themes enabled: use semantic classes (`base-100`, `primary`,
  …), no raw hex/gray/zinc classes.
- Signal board: `/signals` beeps based on first card profit % (1.x→1 beep …
  ≥5→5 beeps). Audio tags live outside `#signal-board` so WS swaps don't cut
  playback. Hide/sort in `assets/scripts/signal-board.ts`; route filter is a WS
  channel input (`orderBy|idr-usdt,...`), URL synced with `replaceState`.
  `Opportunity.list` applies route filter before the global limit (60 rows).
- Worker status is pushed from sender over `/workers/ws`; `/workers/list` returns
  the HTMX fragment. Selection/actions in `assets/scripts/workers-selection.ts`.
- `src/main.ts` error handler reads `error.code` (v2 has no context `code`).
- `tsconfig` pins `jsxImportSource: "@kitajs/html"` so JSX tests load without
  React.

## Env

`PORT` (3000), `LISTER_URL`, `SENDER_URL`. See `apps/ui/.env.example`.
