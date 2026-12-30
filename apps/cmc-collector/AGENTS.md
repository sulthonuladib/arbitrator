# apps/cmc-collector

CLI that scrapes CoinMarketCap's keyless public `data-api` plus venue-specific
web APIs (Indodax, Pintu Pro, Mobee, Pluang) and imports snapshots into lister.
Also generates the sender's Indodax websocket pair table.

## Run

```bash
bun run scrape           # --scrape: write snapshot to data/
bun run import           # --import: apply snapshot to lister
bun run sync             # --all: scrape then import
bun run live             # --live: scan each exchange's own API and reconcile
bun run unlisted         # --unlisted: CMC markets not yet assigned in lister
bun run indodax          # live Indodax-only reconcile (no CMC pair scrape)
bun run indodax:symbols  # regenerate sender indodax-symbols.ts
bun run pintu | mobee | pluang   # live non-CMC venue reconciles
bun test
bun run typecheck
```

Import options: `--prune` (Pintu/Mobee/Pluang delist absent markets),
`--dry-run`, `--no-unmapped-chain`, `--no-live-check` (skip exchange-API
verification on `--scrape`), `--data-dir <path>`. Snapshots in `data/`
(gitignored). Import requires lister reachable (`LISTER_URL`) and `DATABASE_URL`.

## Live exchange verification

`--scrape`/`--all` verify every CMC venue against its own public API before
writing the snapshot (`src/exchange-api.ts`, `src/live-verify.ts`). A market
CMC still lists but the exchange no longer has is dropped so the import delists
it; a live token CMC already lists is added; a live token absent from CMC is
recorded in `snapshot.live.unlisted`. A venue whose live check fails keeps its
CMC rows untouched (never delist on a failed check).

`--live` (`src/live-command.ts`) is a full live reconcile against lister:

- missing markets are delisted even when mapped to real chains, because the
  exchange itself confirmed the pair is gone (`retireMappedMarketIds` in
  `src/import.ts`); without live verification a mapped missing market is still
  only retired;
- new listings already on CMC are created (with UNMPD);
- new listings not on CMC yet (or with an ambiguous ticker) are printed, written
  to `data/new-listings.json`, and tracked as pending/assigned across scans
  (`src/live-track.ts`). `data/live-scan.json` holds the raw scan.
- leveraged tokens and tokenized stocks are not reported as new coins.

Live adapters exist for the 12 CMC venues: rekeningku-com (Reku), tokocrypto,
binance, kucoin, bybit, mexc, lbank, gate, okx, bitget, htx, aster-pro. Indodax is
intentionally excluded (its own pair list carries CMC ids with the MATIC/POL
alias, and `--indodax` already reconciles it live). A venue without an adapter
throws `no live exchange adapter for <slug>`.

`--unlisted` (read-only) checks those same 12 CMC venue APIs live and prints
every market lister has no assignment for yet (matched by exchange + CMC id or
exchange + ticker; tokenized stocks excluded). Supports `--only <a,b>` and
`--json`.

## Structure

```
src/index.ts          CLI arg parsing/modes
src/scrape.ts         CMC + Indodax scrape orchestration (+ live verify)
src/cmc.ts            CMC data-api fetch helpers
src/import.ts         diff/apply snapshot → lister (tested)
src/storage.ts        snapshot read/write
src/config.ts         EXCHANGE_TARGETS, venue constants, aliases, UNMAPPED_CHAIN
src/coin-resolution.ts  shared non-CMC ticker → coin resolver + synthetic ids
src/exchange-api.ts   per-exchange live pair parsers + fetchers (tested)
src/live-verify.ts    snapshot vs exchange-API verification (tested)
src/live-track.ts     live scan/lister diff, new-listing tracker (tested)
src/live-command.ts   --live reconcile runner
src/indodax.ts, indodax-symbols.ts
src/pintu.ts, pintu-scan.ts
src/mobee.ts, mobee-scan.ts
src/pluang.ts, pluang-scan.ts
src/metadata.ts, market-pairs.ts, types.ts
```

## Targets

`EXCHANGE_TARGETS` in `config.ts` (edit there, not inline): Indodax, Reku
(`rekeningku-com`), Tokocrypto, Binance, KuCoin, Bybit, MEXC, LBank, Gate
(`gate-io`), OKX, Bitget, HTX, Aster (`aster-pro`, USDT spot only). Pintu/Mobee/Pluang are separate `--<venue>`
commands because they have no CMC ids. All scraping is keyless.

## Non-obvious rules

- **Existing listings are the user's.** Import only creates missing markets;
  existing markets may only be disabled by the exchange, never re-enabled.
  Chain links and `exchangeSymbol` are never reset (UNMPD→real chains survives).
- New markets link to `UNMPD` placeholder (`--no-unmapped-chain` disables).
- Missing from scrape: delete market (cascade chain links) only if it has no
  real chain; otherwise retire it (`tradeEnabled=false`). Venues with an empty
  scrape are skipped entirely. Pintu/Mobee/Pluang never delist without `--prune`.
- **Indodax:** `market.exchangeSymbol` is `traded_currency_unit`; sender
  subscribes by pair id/`old_ticker_id`, generated into
  `apps/sender/src/workers/orderbooks/indodax-symbols.ts` via
  `bun run indodax:symbols` (don't hand-edit). Suspension → `tradeEnabled=false`;
  maintenance → withdraw/deposit flags on all chain links. IDR pairs only; MATIC
  cmc id folded onto POL. `--indodax` reconciles live including pruning.
- **Non-CMC venue resolution** (Pintu/Mobee/Pluang): CMC slug → alias table →
  exactly one lister coin with same ticker → synthetic id in reserved range
  `1,999,000–2,998,999`. Multiple candidates = conflict: written to
  `data/<venue>-symbols.json` and skipped, never guessed. Placeholder CMC ids:
  Pintu 42069, Mobee 42070, Pluang 42071; `registeredOnCmc: false`.
- Mobee has `MOBEE_DISTINCT_SYMBOLS` to avoid wrong single-ticker matches; check
  `source: "db"` rows in reports.
- Pluang imports non-pro coins too but sender only streams `enableProMode: true`
  (only those have books).
- Aster lists small BSC tokens whose ticker can belong to another CMC coin. When
  one appears, compare `baseAssetAddress` in its exchangeInfo with the CMC coin's
  contracts; add a wrong match to `ASTER_MISMATCHED_TICKERS`.
- Tokenized stocks are **not coins**: `src/tokenized-stock.ts` matches names/slugs
  carrying `tokenized`/`tokenised`, `xStock`, `bStock`, `(Ondo)`/`(Reality)`/
  `(Robinhood)`/`(Derivatives)` or `Pre-IPO`. CMC scrape, live verify/live scan,
  Mobee and Pluang skip them (regular `ONDO`/`Ondo US Dollar Yield` are kept).
  Pintu also skips via its `is_tokenized` flag; only IDR pairs kept.

## Env

`DATABASE_URL`, `LISTER_URL`, `CMC_API_KEY` (optional). See
`apps/cmc-collector/.env.example`.
