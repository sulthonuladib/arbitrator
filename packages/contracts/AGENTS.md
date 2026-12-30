# packages/contracts

Shared framework-free **TypeBox** schemas (`typebox@1`) and cross-service
topology: RabbitMQ routing keys/queues, Redis keys, message shapes, settings,
sender/worker contracts. Single source of truth for anything shared between
services.

## Rule

**Never hardcode a routing key, queue name, or Redis key in a service — import
it from `@arbitrator/contracts`.** Add new events/messages/keys here.

## Contents (all re-exported from `src/index.ts`)

- `messaging.ts` — `ExchangeType`, `RoutingKeys.metadataChanged`,
  `Queues.orderbookFor(exchange)`, `Queues.metadataChanged`.
- `events.ts` — `metadataChangedSchema` (coarse `{version, entity, action, …}`).
- `orderbook.ts` — `normalizedOrderbookSchema` (worker output; `[price, volume]`
  tuples, levels are IDR notional-normalized).
- `worker.ts` — `workerCommandSchema` / `workerEventSchema` (parent↔worker
  control messages), `SymbolSubscription`, `WorkerState`.
- `domain.ts` — `baseCurrencySchema`, `workerStateSchema`, symbol subscription.
- `quote.ts` — Redis opportunities: `OpportunityLegsKey` +
  `opportunityLegsSchema` (lister sync), `OpportunityQuotesKey` + `quoteField` /
  `encodeQuote` / `decodeQuote` (receiver quotes), `OpportunityQuote`.
- `book.ts` — full books in Redis: `OrderbooksKey` + `encodeBook` / `decodeBook`
  and the small `BestPricesKey` + `encodeBestPrices` / `decodeBestPrices`, both
  under `quoteField`. `StoredBook` has one form for every exchange: price of one
  coin in the exchange's own currency, amounts in coins, best price first.
- `volume-signal.ts` — the engine's results: `VolumeSignalsKey`,
  `volumeSignalsSchema`, `decodeVolumeSignals`, `SIGNAL_SIZES`.
- `settings.ts` — `SettingsKey`, `SettingsChannel`, `DEFAULT_SETTINGS`,
  `settingsSchema`/`settingsUpdateSchema`, routing pair key helpers
  (`routingPairKey`, `parseRoutingPairKey`, `normalizeRoutingPairKeys`),
  `decodeSettings`.
- `last-price.ts` — `LastPricePrefix`, `lastPriceKey(symbol)`.
- `sender.ts` — sender API schemas (`orchestratorStatusSchema`,
  `workerStatusSchema`, `liveBooksSchema`, batch/start/stop responses, status WS
  events), and
  `StartedExchangesKey` + `decodeStartedExchanges`.
- `json.ts` — `JsonValue`, `JsonObject`.

## Conventions

- Schemas are TypeBox, not zod: import `{ Type as t, type Static }` from
  `typebox`, never from `elysia`. Custom validators use `Value.Check` /
  `Value.Parse` from `typebox/value`.
- `Value.Check` enforces string `format` (e.g. `occurredAt` date-time).
- Types come from `Static<typeof schema>`.
- Keep this package dependency-light: only `typebox` (`catalog:elysia`). The
  `@arbitrator/contracts` self-dependency in `package.json` is accidental; leave
  unless cleaning deps.
- Has `bun test` coverage (`quote`, `book`, `volume-signal`, `settings`,
  `sender`).
