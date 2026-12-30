# apps/engine

Volume engine: once a second it searches every transfer route for a gap, walks
the two full books against each other, and writes what each trade earns, and at
what size, to the Redis key `volume-signals`. One process; no database, no
RabbitMQ, no HTTP server. lister serves the results at `GET /opportunity/volume`
and `/signals` shows them.

## Run

```bash
bun run dev          # watch mode
bun run typecheck
bun test             # from here, or `bun test apps/engine` from the root
bun run build        # standalone binary dist/arbitrator-engine
```

## Structure

```
src/index.ts       loads the inputs on their own timers, runs a pass a second
src/search.ts      one pass: filter routes by best price, load books, walk (tested)
src/walk.ts        two books against each other: best size, profit per size (tested)
src/live-coins.ts  coins whose book in Redis is the exchange's current one (tested)
src/open-gaps.ts   since when each gap has been open (tested)
```

## Inputs

| What                     | From                                      | Every |
| ------------------------ | ----------------------------------------- | ----- |
| Best prices, full books  | Redis, written by receiver                | 1 s   |
| USDT rate                | Redis `last-price:usdt` (Indodax, lister) | 1 s   |
| Smallest trade           | Redis `arbitrator-settings`, from lister  | 1 s   |
| Coins that are streaming | sender `GET /books`                       | 2 s   |
| Routes                   | Redis `opportunity-legs`, from lister     | 5 s   |
| Exchanges (currency)     | lister                                    | 60 s  |

## Non-obvious rules

- **Everything is in Rupiah.** Stored books are in the exchange's own currency;
  one USDT rate is applied to all of them in a pass, so both sides of a route
  always use the same rate.
- **Best size** = keep buying while the next part still earns `MIN_MARGIN`
  (0.1%). It is not the size with the best percentage: that is always the
  smallest one. It is never under the minimum search volume from the settings:
  a trade that is best below that is taken up to it, and dropped when it then
  earns less than `MIN_MARGIN` as a whole or the books are not that deep.
- **Profits are before fees**, and routes are only as good as lister's
  transfer data: the engine knows nothing about networks.
- `limitedBy: "depth"` means a book ran out of levels, so more may be possible.
  Binance and MEXC only send 20 levels.
- **Do not judge a book by its age.** Quiet coins are only sent when they
  change, so an old book can be right. The sender reports which coins follow
  their exchange and when it published the newest book of each; `LiveCoins`
  trusts a stored book only when it is that one, give or take 10 s. So books
  from before an outage, of a failed subscription, or frozen because RabbitMQ
  or the receiver stopped, are left out. A coin that drops out has 10 s of
  grace, for a reconnect.
- Full books are only loaded for routes whose best prices leave a gap (about
  1,000 of 29,000). Keep it that way: decoding all of them every second is most
  of the work.
- `volume-signals` expires after 10 s, so a missing key means the engine is not
  running. `openedAt` survives a restart shorter than that.

## Env

`REDIS_URL`, `LISTER_URL`, `SENDER_URL`. See `apps/engine/.env.example`.
