# apps/sender

Exchange worker orchestrator. Elysia v2 + Eden on `:3002` (OpenAPI at
`/openapi`); owns a `node:worker_threads` pool and the desired-state reconciler.

## Run

```bash
bun run dev            # bun run --watch src/index.ts
bun run build
# Focused typecheck that EXCLUDES legacy workers:
bunx tsc -p apps/sender/tsconfig.app.json --noEmit
bun test apps/sender/src   # orchestrator + local book + exchange adapters
```

There is no `typecheck` script; use the focused `tsc` above (run from repo root).

## Structure

```
src/app.ts        createApp() builds the Elysia app; exports `app` + `App` type
src/index.ts      exports the app, app.listen(3002) unless inAotBuild()
src/orchestrator/ service.ts (state + debounce), reconcile.ts (PURE, tested),
                  registry.ts (worker adapters), pool.ts (threads, tested),
                  bootstrap.ts (wiring), lister.ts (ListerGateway over the
                  injected treaty client; the client itself lives in plugins/lister.ts)
src/plugins/      lister.ts (decorate `lister` = @arbitrator/sdk treaty),
                  orchestrator.ts (decorate + first reconcile onStart),
                  events.ts (consume metadata.changed -> notifyMetadataChanged,
                  onStop closes the consumer)
src/workers/      protocol.ts (worker control), orderbooks/*.ts (one per exchange),
                  book-stream.ts + local-orderbook.ts (shared snapshot+delta
                  runtime), adapters/*.ts (okx/bitget/bybit frame parsing, tested)
src/types, src/utils, src/vendor   legacy shims (delete once all workers migrate)
```

Route `params`/`body`/`response` schemas are TypeBox (`typebox@1`) imported from
`@arbitrator/contracts` (or `{ Type as t }` from `typebox` locally). No zod, so
`openapi()` needs no `mapJsonSchema`. Contract schemas are validated with
`Value.Check` / `Value.Parse` from `typebox/value`.

`src/index.ts` exports `app` (named + default) and only listens when
`inAotBuild()` is false, so an AOT build can evaluate the route graph without a
socket, a reconcile or a RabbitMQ consumer. Note: `.use(websocket())` currently
makes the bun AOT plugin fail (`Bundle failed`), so `bun build.ts` does not
complete until that is resolved upstream — plain `bun build --target=bun` works.

## Routes

`POST /exchanges/:slug/start` (501 if no adapter), `POST /exchanges/:slug/stop`,
`POST /reconcile` (force full reconcile), `GET /exchanges`, `GET /workers`,
`WS /exchanges/ws` (server-push status; the UI fans this out, nothing polls).

Ticker workers (maker signal board) mirror them under `/tickers`:
`POST /tickers/:slug/start|stop`, `POST /tickers/reconcile`, `GET /tickers`,
`WS /tickers/ws` (same snapshot/status push protocol).

Elysia v2 rules: route options come **before** the handler, and `.ws()` needs
`.use(websocket())` from `elysia/websocket`. Every route carries `detail`
tags (`orchestrator`, `workers`, `events`); the WS route is hidden from OpenAPI.

Lister calls go through `orchestrator/lister.ts` (`@arbitrator/sdk` Eden client).
Eden **rejects** instead of returning an error tuple, so fire-and-forget
reconciles (`schedule()`, `onStart`) always `.catch()` — a lister outage logs and
keeps the server up.

## Ticker workers (maker signals)

A second `Orchestrator` (`createTickerOrchestrator` in `orchestrator/bootstrap.ts`)
runs the **same `reconcile.ts`** with its own started set, its own `WorkerPool`
(worker ids `ticker:<slug>:<n>`) and `orchestrator/ticker-registry.ts`
(`tickerAdapters`, keyed by lister slug). Its desired set is the same
`market/transferable-coins` read, so it subscribes per symbol exactly where a
transferable leg exists; its `syncLegs` calls lister `POST /price-gap/sync`
instead of `/opportunity/sync`. `metadata.changed` nudges both orchestrators.
Starting an exchange's tickers does not start its orderbooks, and vice versa.

- Workers live in `src/workers/tickers/<file>.ts` and publish with
  `createTickerPublisher(exchange)` (`workers/protocol.ts`): call `set(cmcId,
  price)` on every push; it keeps the latest price per coin and flushes one
  `TickerBatchEvent` per second to `Queues.tickerFor(exchange)` with only the
  changed coins, plus every known price every 30 s (so a steady price stays
  "fresh" on the board; a silent feed ages out). Prices are in the venue's
  quote (USDT or IDR) per exchange ticker; the receiver converts.
- `src/workers/tickers/socket.ts` (`createReconnectingSocket`) owns
  reconnect, heartbeat and an idle watchdog; the worker replays its
  subscriptions in `onOpen`. `binance.ts` is the reference worker.
- `maxSubscriptionsPerConnection` in `tickerAdapters` is how many coins one
  worker holds. Venues with an all-coins channel (Indodax
  `market:summary-24h`, Mobee `mini_ticker`, Pintu `market_tickers`, Reku
  `market`, Tokocrypto `!miniTicker@arr`) use 1000 (one worker) and drop
  unsubscribed coins on arrival; the rest subscribe per symbol.
- Venue notes (verified live 2026-12-13; details in each `tickers/*-wire.ts`):
    - **All-coins venues** filter locally; delta-only feeds are seeded from
      REST on connect and when a coin is added (Indodax `ticker_all`, Reku
      `/v2/price`, Tokocrypto `get-products`, Gate `spot/tickers`, MEXC
      `ticker/price`), and a seed never overwrites a price the socket already
      sent on that connection. Unknown coins are reported from the REST list
      or a full snapshot; **Reku cannot report them** (`/v2/price` lists ~44
      coins, so unknown and quiet look the same).
    - **Indodax** `market:summary-24h` rows are `[pair, ts, last, low, high,
      open, volIdr, volBase]`; renamed markets stream on the old id, so the
      worker accepts both the `indodax-symbols.ts` id and `<ticker>idr`.
    - **Pluang** prices come from `wss://socket.pluang.com` (unsigned, needs
      `Origin: https://pluang.com`), topic `asset_price:crypto:<T>`; the
      worker publishes `midPrice` (a broker quote, not a trade). ~46 topics
      per connection, hence capacity 40. A coin that never pushes within 120 s
      is reported (a quiet coin such as USDT-IDR can take ~64 s to push first).
    - **Tokocrypto**'s legacy host also relays Binance global pairs; only
      `<T>IDR` symbols are kept.
    - **KuCoin** `/market/ticker:A,B,…`: at most 100 symbols per topic (error
      509), unknown symbols are acked and then silent, so they are checked
      against `GET /api/v2/symbols` on connect.
    - **MEXC** per-symbol topics are capped at 30 per connection, so the
      worker uses the all-symbols `spot@public.miniTickers.v3.api.pb@UTC+8`
      (checked against `exchangeInfo`).
    - **Gate**: one unknown pair fails the whole subscribe frame (code 2), so
      pairs are checked against REST first and a failed frame is re-sent
      without the named pair. **Bybit** fails a frame for one bad topic too
      (retried without it). **LBank** `tick`: 10 pairs per frame; a bigger
      frame is dropped without a reply, so each pair waits for its own ack.
- Live-test a worker without the orchestrator or lister:
  `bun scripts/ticker-probe.ts <slug> <file> <cmcId:SYMBOL,...> [seconds]`
  (needs local RabbitMQ; drains the ticker queue it reads).
- Add a new ticker worker to `ticker-registry.ts` and to the ticker list in
  `build.ts`; `tsconfig.app.json` already includes `src/workers/tickers/**`.

## Non-obvious rules

- **`orchestrator/reconcile.ts` stays pure** (no I/O, time, or randomness). All
  lister/worker I/O sits at the edges in `service.ts`/`pool.ts`. Keep the tests
  passing.
- Reconcile is level-triggered/single-flight with a 300 ms debounce: recompute
  full desired state, apply only the delta. Never apply an event's diff directly
  (ADR 0001).
- **Control vs data plane (ADR 0002):** `postMessage` carries control only
  (`workerCommandSchema`/`workerEventSchema`); orderbook data goes to RabbitMQ
  directly from each worker (`sendToQueueNow` to `Queues.orderbookFor(exchange)`).
  Do not route orderbook data through the parent. `createOrderbookPublisher`
  asserts that queue first, so an exchange added while the receiver is running
  still has a queue to publish into (the receiver only declares queues at boot).
- Migrated workers use the contracts protocol (`bootstrap` / `onCommand` /
  `createOrderbookPublisher`): `binance`, `bitget`, `bybit`, `gate-io`,
  `indodax`, `kucoin`, `lbank`, `mexc`, `mobee`, `okx`, `pintu`, `pluang`, `reku`,
  `tokocrypto`. Legacy workers still read
  `Bun.argv` and `self.postMessage` and use the `src/types` / `src/utils`
  shims: `bitmart`, `huobi`.
- `okx`, `bitget` and `bybit` stream a snapshot followed by incremental
  updates, so their worker entries are one line: `runBookStream(<adapter>)`
  (`workers/book-stream.ts`). The runtime keeps one `LocalOrderbook` per symbol,
  publishes nothing before a snapshot, and resyncs a book (batched unsubscribe +
  subscribe: the only way these exchanges re-send a snapshot) on a sequence
  break or a book that a merge crossed. Integrity is the sequence chain only:
  OKX `prevSeqId` == last `seqId` (its `checksum` is deprecated and always 0),
  Bitget `pseq` == last `seq` (no checksum on v2 spot `books`), Bybit `u` ==
  last `u` + 1 on `orderbook.50`. A book whose _snapshot_ is already crossed
  (OKX pre-open) is not published and not resynced.
  A watchdog re-requests symbols with no snapshot after 15 s and gives up after
  3 attempts (reported via `postError`); reconnect resets every book and
  replays all subscriptions. Reconcile `unsubscribe` frees the book immediately.
  Bybit fails a whole subscribe batch for one bad topic, so its adapter maps
  `req_id` -> topics and retries the rest (`ctx.retry`); OKX and Bitget reject
  only the bad arg. OKX's URL is port 443 (8443 is being retired).
  Adapters own only parsing + sequence rules; test them in
  `adapters/adapters.test.ts` with the fake context (frames there are trimmed
  live captures).
- These exchange hosts (and binance/mexc) are DNS-blocked by Indonesian ISP
  resolvers (they answer with a block-page IP, which surfaces as TLS
  `certificate has expired` / `ECONNREFUSED`). The host must use a resolver
  such as 1.1.1.1; containers inherit it from the host.
- Indodax displays `traded_currency_unit` (what lister stores as
  `market.exchangeSymbol`) but subscribes with its pair `id` (or with
  `old_ticker_id` for renamed markets — AAVE trades as `lendidr`). The worker
  maps CMC id -> pair id through `workers/orderbooks/indodax-symbols.ts`
  (generated from `indodax.com/api/pairs`), falling back to `<ticker>idr`.
  Regenerate it with `bun run indodax:symbols` in `apps/cmc-collector`; do not
  hand-edit the table.
- Pintu subscribes to `aggrbook.snapshot.50.<ticker>-IDR` and is IDR-quoted:
  the worker multiplies the reported base volume by price so the published
  level is `[price, idr_notional]`, which is what the receiver expects for
  `baseCurrency: "idr"`. The server sends `heartbeat-request`; the worker echoes
  its `request_id` with `heartbeat-response`.
- Reku's lister slug is its CMC slug, `rekeningku-com` (worker file
  `orderbooks/reku.ts`, wire helpers + tests in `workers/reku.ts`). Market
  data is public: `wss://stream.reku.id/socket/websocket?vsn=2.0.0` is a
  Phoenix channel socket (`[joinRef, ref, topic, event, payload]`, heartbeat on
  topic `phoenix` every 30 s). `order:<rekuCoinId>` pushes the full 40-level
  book (`{ bs: { b, s } }`) only when it changes, never on join, so each joined
  coin is seeded from `GET api.reku.id/v2/orderbook?symbol=<CD>_IDR`. Topics use
  Reku's internal coin id, resolved from `GET api.reku.id/v2/price` (`cd` ->
  `id`); an unknown topic is still acked `ok`, so unknown tickers are rejected
  before joining. Levels are `[idr_notional, price, base_volume]`; the worker
  publishes `[price, idr_notional]`. Books are flushed at most once a second
  per coin, keeping the latest (a quiet book must not lose its last change).
- Mobee (`mobee`, created by cmc-collector's `--mobee` scan) streams from
  `wss://service-v2.mobee.com/ws`: public, **protobuf** binary frames with no
  published `.proto`. `workers/mobee.ts` holds a minimal codec plus the field
  numbers read off live frames (documented at the top of that file; tests use
  real captures). Topic `order_book.<exchangeSymbol>_IDR.current` pushes the
  full top-50 book on subscribe and every ~2 s; levels are base quantity, so
  the worker publishes `[price, price * qty]`. An unknown pair is rejected in
  the `ack` (`Not supported`), reported per cmcId. The server closes with
  1009 on a frame over ~1 KB, so subscribes are split into <=900-byte frames;
  one socket held all ~240 IDR books in a live test. No app heartbeat.
- Pluang (`pluang`, created by cmc-collector's `--pluang` scan) speaks
  **socket.io v5 on engine.io v4** at `wss://crypto-socket.pluang.com/socket.io/`
  and the handshake is **signed**: the query carries `x-timestamp`
  (`YYYY-MM-DD HH:MM:SS` UTC) and `x-signature` = SHA-256 of
  `socket-service-<secret>-<timestamp>` (secret from the web bundle, in
  `workers/pluang.ts`). Without it: socket.io `44{"message":"Signature is
required"}`. `wire: 0{open}` → send `40` → `40{ack}` → send
  `42["subscribe",{"topics":[...]}]`; the server pings (`2`) every 25 s and
  wants `3`.
  Topics are `one_second:crypto:order_book:<cryptoId>_<granularity>` and the
  **granularity is the coin's price step**, taken from
  `trading-info?cryptocurrency=<ticker>` — a wrong step (XRP is `_0.001`, PEPE
  `_0.000001`) silently publishes nothing, so it is never derived from the
  ticker. `cryptoCurrencyInfo` maps ticker → id and, via `enableProMode`, says
  whether a book exists. A push is the full top-10 per side once a second
  ({ bids, asks } with base quantity), so the worker publishes
  `[price, price * qty]` immediately — no snapshot/delta state (the web terminal
  shows the same three columns: price, quantity, total).
  **A non-pro coin has no depth at all**, so it is skipped without opening a
  socket — measured, not assumed: all 346 `enableProMode` channels streamed and
  all 295 non-pro channels (each tried on its own connection) never produced a
  frame, while `trading-info` returns a channel for all 641. USDT-IDR is one of
  them, and the page says so itself: its Order Book tab renders "Order Book
  tidak tersedia untuk USDT". Nothing else publishes USDT depth either —
  `crypto:bid_ask:<id>` on `wss://socket.pluang.com` is pro-only,
  `pluang-orders-socket-service.pluang.com` wants an access token and carries
  the user's own orders, and there is no REST book endpoint. The only non-pro
  feed is a scalar quote (`crypto:price:<TICKER>`: `buyBackPrice`/`sellPrice`/
  `midPrice`, no size), which must not be faked into a one-level book.
  `isTradable` is the order-ticket flag (126 non-pro coins are untradable, all
  346 pro coins are tradable) and does not gate the book.
  **One connection carries at most 4 orderbook topics**; the 5th is answered
  with socket.io `rateLimitExceeded` naming the topic, and the worker moves that
  topic to another connection (2 retries, then `postError`). The limit is per
  connection, not per IP: a live test held all 346 books on 87 sockets in one
  process. The wire helpers (URL signature, framing, REST payloads, book
  parsing) live in `workers/pluang.ts` and `workers/pluang.test.ts` covers them
  with live-captured frames.
- LBank (`lbank`; the CMC exchange slug is the lister slug) speaks the **V3**
  API: public market data on `wss://openapi.lbank.com/wss/openapi/public`
  (private `.../wss/openapi/user/private`, REST `https://openapi.lbank.com`;
  the host is only in the V3 _integration guide_, never on the websocket pages).
  The legacy V2 socket on `wss://www.lbkex.net/ws/V2/` (one
  `{"action":"subscribe"…}` frame per pair, `btc_usdt`) still streams but is
  retired on 2027-01-01, and its hostnames are DNS-blocked by Indonesian
  resolvers. V3 pairs are `<BASE>_<QUOTE>` (`BTC_USDT`); `market.exchangeSymbol`
  is CMC's `BTC`, so the worker derives the pair. A subscribe frame carries one
  `tps` element — `{"op":"sub","ts":…,"tid":…,"tps":[{"t":"depth","ch":"spot","p":{"pairs":[…],"l":50}}]}` — with **10 pairs per frame** (the docs say 30, and a bigger frame is answered with a bare `{}` and silently dropped, so the worker re-queues the pairs it has not seen acked). Each pair is acked separately (`tps.p.pairs` = that pair, `data.code` 200 / 40001 bad parameter / 40002 unknown symbol) and `unsub` must repeat `p.l`. Every push is a **complete** 50-level snapshot (`data.s`, `b` / `a` as `["price","base_qty"]`), so no local book; `q` may repeat or skip. The server pings every 30 s (answer `{"op":"pong","ts"}`) and the client pings every 20 s. 100 subscriptions on one connection all streamed (BTC ~4 depth/s), with no cap hit at 300. 16 CMC pairs (MANTLE, FXS, MYTH, …) are not on LBank's own pair list and come back 40002: reported per cmcId, not retried.
- Tokocrypto (`tokocrypto`, CMC exchange id 710, a cmc-collector CMC target)
  is IDR-quoted and its books are split across **two** Binance-compatible
  "cloud stream" hosts, both configured on the trade page:
    - `wss://stream-cloud.binanceru.net/stream` (`WS_HOST`) serves the legacy
      `type: 1` markets (BTC, ETH, TKO, …). `<ticker>idr@depth20` is a
      **partial-depth snapshot** (`{ lastUpdateId, bids, asks }`, no `U`/`u`),
      top 20 per side, at most once a second while the book changes.
    - `wss://stream-toko.2meta.app/stream` (`SPOT_WS_NEW_HOST`) serves the newer
      `type: 3` markets (every 2024+ listing: VELO, GOAT, ALCH, …). The same
      stream name is a **diff** there (`{ e: "depthUpdate", U, u, pu, b, a }`,
      size 0 removes a level, `pu` must equal the previous `u`), and `@depth` is
      uncapped. There is no snapshot frame, so the worker seeds the book from
      `GET www.tokocrypto.com/open/v1/market/depth?symbol=<TICKER>_IDR&limit=20`
      (`{ code, data: { lastUpdateId, bids, asks } }`) and chains diffs; buffers
      diffs while the REST call is in flight, reseeds on a `pu` break, and drops
      every diff book on reconnect. `limit` must be >= 5 (2 or 3 answer
      `1106 Incorrect Page number`).

    Neither host cross-serves the other's pairs and both silently accept an
    unknown stream, so the worker keeps one socket per host and subscribes every
    symbol on both; the frame shape decides which book it is. Levels are base
    quantity, so it publishes `[price, price * qty]`; contract books are flushed
    at most once a second (partial snapshots go out as they arrive). A malformed
    stream answers `{ error: { code, msg }, id }` and the server closes with
    1008, so a ticker that is not plain alphanumerics is refused before it can
    take the socket (and every other book on it) down. An unknown but
    well-formed stream is silently accepted (a delisted pair just goes quiet).
    Server pings every 20 s, `ws` pongs automatically, no app heartbeat. Naming,
    frame parsing and `TokocryptoBook` live in `workers/tokocrypto.ts` (tests use
    real frames from both hosts).

- To typecheck a worker, add its file to `tsconfig.app.json` `include`. That list
  currently names `binance`, `bitget`, `bybit`, `gate-io`, `indodax`, `kucoin`,
  `lbank`, `mobee`, `okx`, `pintu`, `pluang`, `reku`, `tokocrypto` plus the
  book-stream runtime — `mexc` is migrated but not included yet, so it is not
  covered by the focused `tsc`.
- A new worker entry must also be added to `build.ts` (`entrypoints`), or the
  runtime image has no file to spawn.
- A worker that dies is respawned by the pool, not by a reconcile; worker socket
  retry is the worker's own concern.
- Started exchanges need lister reachable (`LISTER_URL`, default
  `http://localhost:3001`).
