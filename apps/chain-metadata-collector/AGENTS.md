# apps/chain-metadata-collector

CLI that crawls each exchange's own API for coin→chain state (networks listed,
withdraw/deposit enabled) and reconciles it into lister's `chain` and
`chain_link` tables. Complements `cmc-collector` (which only knows markets exist
and links them to `UNMPD`).

## Run

```bash
bun run scrape    # crawl exchanges → snapshot in data/
bun run import    # apply snapshot to lister
bun run sync      # scrape + import
bun run analyze   # network-equivalence report from snapshot (read-only)
bun test
bun run typecheck
```

Options: `--only a,b` (restrict exchanges), `--no-canonicalize`,
`--replace-unmapped`, `--dry-run`, `--data-dir <path>`.

## Structure

```
src/index.ts        CLI/modes
src/scrape.ts       crawl adapters → snapshot
src/import.ts       apply chains/links to lister via SDK
src/chains.ts       deterministic chain label canonicalization (tested)
src/analyze.ts      union-find network-equivalence report (--analyze)
src/exchanges/*.ts  per-exchange adapters (aster, binance, bitget, bybit, gate-io,
                    indodax, kucoin, mexc, okx)
src/lister.ts, storage.ts, report.ts, http.ts, config.ts, types.ts
```

## Exchanges

Slugs keyed by lister `exchange.slug`: `binance`, `gate`, `kucoin`, `bitget`,
`okx`, `bybit`, `mexc`, `indodax`, `aster-pro`. `gate-io` and `aster` accepted as
aliases for `--only`. Aster is an orderbook DEX: its deposit/withdraw lists per
network are the chain links; "Aster Chain" itself is not a transfer network.
OKX/Bybit/MEXC need API keys (`OKX_*`, `BYBIT_*`, `MEXC_*`); missing keys record
the adapter as skipped, not failure. Indodax publishes no chain data → stays on
`UNMPD`.

## Non-obvious rules

- Chain naming (`chains.ts`) resolves deterministically: curated alias table →
  qualifier pass (`LINEAETH→LINEA`, `KAVAEVM→KAVA`, `XTZEVM→XTZ`) → own new
  chain (reported unmapped). Bitcoin spellings fold to `BTC`. Don't merge
  deliberately distinct networks (`ARBNOVA`, `ETHW`, `LIGHTNING`, …). Extend
  `CHAIN_ALIASES` rather than guessing.
- Import matches market by `exchangeSymbol` (fallback coin symbol) within
  exchange; chain by code, else by canonical code
  (a hand-made `BEP20` is `BSC`), else created; creates/updates chain links' withdraw and
  deposit flags. Nothing else is deleted.
- A market's `UNMPD` placeholder link is never removed by default (means "chain
  not yet verified"); `--replace-unmapped` opts in once a real link exists.
- `--analyze` uses contract-address evidence + canonical rules + name equality
  to propose network equivalence; writes `data/network-equivalence.json`, never
  touches lister. Merges backed only by name are flagged for review.
- Snapshots in `data/` (gitignored). Import requires lister (`LISTER_URL`).

## Env

`LISTER_URL`, `MEXC_*`, `OKX_*`, `BYBIT_*` (optional). See
`apps/chain-metadata-collector/.env.example`.
