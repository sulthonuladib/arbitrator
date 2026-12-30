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
src/views/components/*    rows, modals, dropdowns, SignalCard, icons, etc.;
                          PageToolbar = navbar slot, CatalogToolbar = list pages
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
- Page controls (search, filters, tabs, add buttons) live in the navbar, not in
  the page: pass `toolbar` to `BaseLayout`, and send `<PageToolbar oob>` in the
  htmx page response (empty if the page has none) because the navbar is outside
  `#main-content`. Results reach their form through `form="<id>"`, which
  carries values but not events: a control there must submit the form itself
  (`RowsSelect`). Filter list responses refresh toolbar counts with `hx-partial`.
  Check that a toolbar still fits one row in a half-screen window (~940px); it
  wraps when the navbar itself is narrower than the `@3xl` container breakpoint.
- daisyUI has all themes enabled: use semantic classes (`base-100`, `primary`,
  …), no raw hex/gray/zinc classes.
- The UI is drawn at 90%: `styles.css` sets the root font size and scales
  Tailwind's breakpoints along. Size things in `rem`, not `px`, and scale any
  hand-written breakpoint too (`drawer-state.ts` repeats `lg`).
- Signals are drawn in the browser. The page carries each list's signals as JSON
  and `/signals/ws` sends raw numbers; `assets/scripts/signal-stream.ts` renders
  them with the same JSX as the server (`SignalBoard`, `SignalCard`). So those,
  `views/pages/signal-panes.ts`, `signal-frames.ts` and `utils/format.ts` must
  stay free of server imports. A new number on a card goes through
  `metricTexts`, which also updates it in place.
- Signal WS: one socket per page. The browser sends every list it shows
  (`SubscribeSchema`), the server answers per channel (`channelOf`: sort plus
  routes) with a `full` frame on joining and `diff` frames after, once a second
  (`REFRESH_INTERVAL`). Sockets are looked up by `ws.id`: Elysia passes a new `ws`
  wrapper to every event, so identity comparisons never match. `Opportunity.list`
  applies the route filter before the global limit (60 rows).
- Signal frames only hold what a card draws, to the digits it shows
  (`toSignal`), and updates only the numbers that moved. Exchanges come once with
  the page and coins once per connection; signals name both by ID and the browser
  looks them up (`assets/scripts/signal-catalog.ts`). It loads
  `/signals/exchanges` when a signal names an exchange added since; a renamed
  coin or exchange shows after a reload.
- Signal lists: `/signals?panes=1..4` shows them side by side; no query at all
  opens `DEFAULT_PANES` (A/B/D beside C), which is why the URL always names
  `panes`. The first list uses `route`, `hide`, `orderBy`, `volume`,
  `min`, `size`, `mute`; further ones add their number (`route2`, …). Filters live in the navbar
  (`SignalToolbar`): buttons for a lone list, one menu per split list. A pane
  names its form in `data-signal-pane`; lists can show the same signal, so look
  cards up by `data-signal-id` inside their pane, never by `id`.
- Each list has a search (`volume`) and a minimum profit (`min`). `best` shows
  each route once, at the volume that earns the most, from the volume engine
  through lister's `/opportunity/volume`; `old` is the search from before it, and
  its cards have no "Open for". The endpoint also takes fixed sizes, which the
  page does not use.
- On a card, buy volume is what the trade spends and sell volume what it gets
  back.
- The lists last open are also saved in `localStorage`, as that query string. A
  plain `/signals` goes there (`restorePanes` in `board-state.ts`), so it only
  shows `DEFAULT_PANES` the first time; a URL with a query always wins. New list
  state belongs in `paneParams`, which covers both.
- Signal updates redraw every list each second, so keep them under a frame. No
  `:has()` rule may match an element around the lists: each added or removed card
  then restyles the whole page. Use an attribute, like `data-fill-screen`
  (`fillScreen` in `BaseLayout`, kept in step by `signal-split.ts`).
- Cards slide to a new rank (`assets/scripts/card-glide.ts`) and crossfade to the
  other size (`fadeToSize`), unless "Animate cards" in the toolbar is off or the
  tab is hidden. Without a choice, the system's reduced motion decides. Check
  `canAnimateCards()` before animating a card.
- Card size (comfortable/compact) and "Animate cards" are kept in `localStorage`,
  not in the URL: they belong to the device (`assets/scripts/card-view.ts`).
- The alarm beeps by the best first card's profit % among unmuted lists (1.x→1
  beep … ≥5→5 beeps), again on every live message once the last clip ended. No
  messages means no sound: check that workers are running. It must work while the
  page is in the background, so nothing on its way may wait for
  `requestAnimationFrame`. Audio tags live outside `[data-signal-board]` so
  redraws don't cut playback.
- Worker status is pushed from sender over `/workers/ws`; `/workers/list` returns
  the HTMX fragment. Selection/actions in `assets/scripts/workers-selection.ts`.
- `src/main.ts` error handler reads `error.code` (v2 has no context `code`).
- `tsconfig` pins `jsxImportSource: "@kitajs/html"` so JSX tests load without
  React.

## Env

`PORT` (3000), `LISTER_URL`, `SENDER_URL`. See `apps/ui/.env.example`.

The `Server-Timing` header is on when running from source with `NODE_ENV`
`development` (the default) or `local`. The compiled app never sends it: AOT
fixes each route's hooks at build time, so don't register hooks based on a
runtime `env` value.
