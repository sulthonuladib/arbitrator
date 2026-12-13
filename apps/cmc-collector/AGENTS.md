# apps/cmc-collector

CLI that scrapes CoinMarketCap's **keyless** public `data-api` (plus Indodax's
`api/pairs`, Pintu's Pro web APIs, Mobee's and Pluang's web APIs) and imports a
snapshot into the lister database. No API key needed.

## Run

```bash
bun run scrape   # --scrape: write a snapshot to the data dir
bun run import   # --import: apply the stored snapshot to lister
bun run sync     # --all: scrape then import
bun run indodax  # --indodax: live Indodax-only reconcile (no CMC pair scrape)
bun run indodax:symbols  # regenerate the sender's Indodax websocket pair table
bun run pintu    # --pintu: live Pintu Pro reconcile (symbol-matched, no CMC ids)
bun run mobee    # --mobee: live Mobee reconcile (IDR pairs, CMC-slug matched)
bun run pluang   # --pluang: live Pluang reconcile (IDR pairs, CMC-slug matched)
bun run typecheck
bun test

# raw flags:
bun run src/index.ts --help
```

Import options: `--prune` (Pintu/Mobee/Pluang only: delist absent markets),
`--dry-run`, `--no-unmapped-chain`, `--data-dir <path>`.

- Snapshots land in `apps/cmc-collector/data/` (gitignored).
- Import requires the lister DB (`DATABASE_URL`) and a reachable lister service;
  it goes through `@arbitrator/sdk`'s Eden client, unwrapped by `must()` in
  `src/import.ts`.
- **Existing listings are the user's.** The import diff (`diffMarkets` in
  `src/import.ts`, tested in `src/import.test.ts`) only creates markets lister
  lacks. On a market that already exists the exchange can only **disable**
  trading (a suspension): an import **never re-enables** a disabled market,
  because it may have been disabled by hand (it is counted as `kept-disabled`
  in the summary; re-enable it yourself). Its chain links and `exchangeSymbol`
  are never reset, so replacing `UNMPD` with real chains survives every
  import. A scraped ticker that differs from the stored one is only a warning.
- Only a **new listing** is linked to the placeholder `UNMPD` chain (unless
  `--no-unmapped-chain`, `src/config.ts`). An existing market with no link is
  left without one. The link is posted right after its market is created,
  never in a later pass: an import that died between the two left markets
  that every later run treats as existing, so they never got `UNMPD`.
- A listing missing from the scrape is **delisted** (the market is deleted,
  cascading its chain links) **only while it has no real chain**. A market
  mapped to any chain other than `UNMPD` is **retired** instead: kept, with
  trading disabled (`retired` in the summary). Deleting it would lose the
  mapping, and a relist would come back as a new market on `UNMPD`; kept, a
  relist matches it again (still disabled until you re-enable it). This
  applies only to exchanges present in the snapshot; a venue whose scrape
  came back empty is skipped entirely. Pintu, Mobee and Pluang opt out of
  delisting unless `--prune`.
- Scrape targets are configured in `src/config.ts` `EXCHANGE_TARGETS` — edit
  there, not inline. Each target has a `source`: `cmc` or `indodax`. Pintu,
  Mobee and Pluang are deliberately not in that list because they have no CMC
  ids; their `--<venue>` commands resolve tickers against lister first.
- LBank (`slug: "lbank"`, CMC exchange id 333, 861 USDT pairs) is a plain `cmc`
  target. CMC's `baseSymbol` is `BTC`, not LBank's own `BTC_USDT`, so the
  sender worker derives the websocket pair from `market.exchangeSymbol`. 16 of
  CMC's pairs are absent from LBank's own pair list, so the orderbook socket
  rejects them; nothing to fix in the scrape.
- Tokocrypto (CMC id 710) is a plain IDR target, not a dedicated scan: CMC's
  per-pair `baseSymbol` is the same ticker the exchange streams with (`BTC`,
  `TKO`, …), unlike Indodax. CMC's list lags the venue by a couple of pairs —
  `ZIL/IDR` and `USDC/IDR` were live on Tokocrypto but missing from CMC in
  2025-12 — and, as for every CMC target, the scrape is the source of truth: a
  market added by hand for a ticker CMC does not list would be delisted by the
  next import.
- HTX and BitMart are no longer scrape targets. Their existing lister rows are
  left alone (the generic import only touches exchanges present in a snapshot).

## Indodax special case

Indodax is scraped from `https://indodax.com/api/pairs`, not CMC, because CMC's
`baseSymbol` is not the ticker Indodax subscribes with.

- `market.exchangeSymbol` stores Indodax's `traded_currency_unit` (`T` for
  Threshold, `POL` for Polygon) — the ticker the UI shows.
- The orderbook websocket subscribes with the pair `id` instead
  (`thresholdidr`), except for renamed markets, where it keeps streaming the
  pre-rename ticket (`old_ticker_id`: AAVE is `aaveidr` but only `lendidr`
  publishes). That mapping lives in the sender worker
  (`apps/sender/src/workers/orderbooks/indodax-symbols.ts`), keyed by CMC id.
  It is generated, not hand-written: `bun run indodax:symbols` (or
  `--indodax-symbols`, `--dry-run` to print, `--out <path>` to redirect)
  rebuilds it from the live pair list through the same normalization the
  importer uses (`src/indodax-symbols.ts`).
- `is_market_suspended` becomes `tradeEnabled: false` (and back to `true` when
  the suspension clears).
- `is_maintenance` becomes `chainSuspended` on the snapshot market. Every chain
  link of that market gets `withdrawEnabled`/`depositEnabled` set to the pair's
  state — disabled during maintenance, re-enabled when it clears.
  `disable_deposit` also feeds `depositEnabled`. This is deliberately coarse:
  Indodax reports one state for the whole coin, so per-network differences from
  the chain-metadata collector are overwritten for Indodax markets.
- `cmc_id 3890` (MATIC) is folded onto `28321` (POL) with
  `INDODAX_CMC_ID_ALIASES`.
- Only IDR pairs are kept; USDT books duplicate coins that already have an IDR
  pair. Pairs with no `cmc_id` are skipped with a warning.

The dedicated `--indodax` / `bun run indodax` command is a live, Indodax-only
reconcile. It creates/updates Indodax coins and markets, syncs trade and chain
flags, prunes markets missing from the live pair list (cascading their chain
links), and deletes coins left with no market on any exchange. It still uses the
CMC coin map for canonical metadata, but never reads a CMC pair list. It is the
safe way to run maintenance updates frequently without scraping every other
venue. The maintenance sync is the one place an import writes to existing chain
links: it toggles their withdraw/deposit flags but never adds or removes links.

A full wipe of the existing Indodax assignments is still not scripted: the scan
only deletes markets that are absent from the live pair list, so coins still
listed (and their real chain links) are preserved.

## Pintu special case

Pintu is not registered on CMC and publishes no documented public API. The
`--pintu` / `bun run pintu` scan reads the keyless web APIs behind
`pintu.co.id/pro`:

- `api.pintu.pro/v1/public/get-symbols-reference` — authoritative Pro pair list
  (IDR only). `is_tokenized` rows are skipped: they are tokenized stocks, not
  crypto markets.
- `api.pintu.co.id/v3/transaction/market/list` — display name, logo and trading
  state.
- `api.pintu.co.id/v2/wallet/supportedCurrencies` — metadata fallback for
  Pro-only symbols the retail catalogue hides (MKR).

Because there are no CMC ids, each Pintu ticker is resolved against lister:

1. an explicit `PINTU_SYMBOL_ALIASES` entry wins (`DOGE`→Dogecoin,
   `MEME`→Memecoin, `PUMP`→Pump.fun);
2. exactly one lister coin with that ticker is reused;
3. otherwise a stable synthetic id is allocated from the reserved
   `1,999,000–2,998,999` range (`src/coin-resolution.ts`). Starting at 1999
   would collide with real CMC ids (2010 is ADA), which is why the range is
   high.

A ticker with several lister candidates is a conflict: it is printed, written
to `data/pintu-symbols.json`, and skipped — never guessed. Review that file
after a scan and add an alias (or fix the lister coin) when a new collision
appears.

Missing Pintu markets are left untouched by default because a skipped ticker
must not delist an existing market; pass `--prune` to delete markets absent
from the live Pro list (and orphan coins). `--dry-run` prints the whole
resolution and import diff without writing.

Pintu markets start on the `UNMPD` placeholder like every new market. Chain
mapping is intentionally deferred (the wallet catalogue exposes networks, but
the initial import does not need them).

## Mobee special case

Mobee (`mobee.com`) is not on CMC and has no documented public API. The
`--mobee` / `bun run mobee` scan reads the keyless endpoints behind
`mobee.com/app/spot-trade` (found by watching the page's network traffic):

- `service-v2.mobee.com/v1/market/summary` — coins grouped by tag; the `All`
  tag is the universe, each coin lists its quote pairs (`IDR`, `USDT`, `USDC`).
  Only coins with an `IDR` pair are kept.
- `service-v2.mobee.com/v1/modulus/utils/coin-stats` — metadata keyed by
  lower-case ticker. `data_source: "CoinMarketCap"` rows carry the CMC `slug`;
  `Internal`/`CoinGecko` rows put a pair name or a CoinGecko slug there instead.

Resolution (`resolveMobeeCoins`, tested in `src/mobee.test.ts`):

1. a CMC slug found in the active coin map (`fetchCoinMapBySlug`) — ~90% of
   coins, including Mobee tickers that differ from CMC's (`NVDAX` is CMC
   `NVDAON`);
2. `MOBEE_SYMBOL_ALIASES`;
3. exactly one lister coin with the same ticker (also catches CMC slugs that
   were renamed since Mobee copied them: `eigenlayer` -> `eigencloud`);
4. a synthetic id from Pintu's allocator and reserved range.

A single-candidate ticker match can still be the wrong coin: Mobee's `MGO` is
MetaGO, not Mango Network. Such tickers go in `MOBEE_DISTINCT_SYMBOLS`, which
skips step 3 and gives them their own synthetic id. Names cannot automate this
(`EIGEN` is "EigenLayer" on Mobee and "EigenCloud" in lister). After a scan,
check the `source: "db"` rows in the report against the other venues' prices.

Several lister candidates (`RAI`) is a conflict: reported in
`data/mobee-symbols.json` and skipped. `market.exchangeSymbol` is Mobee's own
ticker, which is what the sender worker subscribes with. Tokenized stocks
(xStocks/Ondo) are kept: they are CMC-listed tokens. The exchange row is
`slug: mobee`, placeholder `cmcId` 42070, `registeredOnCmc: false`. Like Pintu,
missing markets are only delisted with `--prune`; `--dry-run` prints the diff.

## Pluang special case

Pluang (`trade.pluang.com`) is not on CMC and has no documented public API.
The `--pluang` / `bun run pluang` scan reads the keyless endpoint behind the
trade page (found in its Next.js bundle):

- `api-pluang.pluang.com/api/v4/asset/cryptocurrency/web/cryptoCurrencyInfo` —
  the whole IDR universe in **one** request. Needs `origin`/`referer`
  (`https://trade.pluang.com`) and `x-platform: desktop-web` headers; without
  them the CDN answers `Access Denied`. Each row has Pluang's own ticker
  (`symbol`), display name, icon, `enableProMode`, and
  `exchangeSymbols.coinmarket`, which is a **CMC slug** (~99% of rows carry
  one). `currencyCode` is always `IDR`; `shortName` is `<TICKER>-IDR`.
- `.../trading-info?cryptocurrency=<TICKER>` — per coin, and only the sender
  worker uses it (the orderbook channel + price step, see `apps/sender`).

Resolution is the shared non-CMC ladder (`src/coin-resolution.ts`, also used by
Mobee): CMC slug → `PLUANG_SYMBOL_ALIASES` → exactly one lister ticker →
synthetic id in the reserved range. Conflicts are reported in
`data/pluang-symbols.json` and skipped. The two seeded aliases are coins Pluang
publishes **without** a slug: `PEPE`→Pepe (24478, else one of 14 same-ticker
coins) and `VELO`→Velo (7127, not Velodrome). Stale slugs (`polkadot-new`,
`toncoin`, `defituna`) miss the active coin map and fall through to the ticker
step; Pluang names are not used, they are too loose.

**Only `enableProMode: true` coins have a live order book** (346 of 641 at scan
time; verified frame by frame: 346/346 pro channels stream, 295/295 non-pro
channels are silent). Subscribing to a non-pro coin's channel yields no frames
at all — USDT included, even though `trading-info` returns a channel for it and
the trade page is the USDT-IDR one (its Order Book tab literally renders "Order
Book tidak tersedia untuk USDT"). The scan imports
those markets anyway (they are real markets for the transfer matrix); the
sender worker skips them. `market.exchangeSymbol` is Pluang's own ticker, and
the exchange row is `slug: pluang`, placeholder `cmcId` 42071 (unused; next to
Pintu's 42069 and Mobee's 42070), `registeredOnCmc: false`. Like Pintu and
Mobee, missing markets are only delisted with `--prune`.

Files: `index.ts` (CLI/arg parsing), `scrape.ts`, `import.ts`, `storage.ts`,
`cmc.ts`, `coin-resolution.ts` (shared non-CMC resolver + synthetic ids),
`indodax.ts`, `indodax-symbols.ts`, `pintu.ts`, `pintu-scan.ts`,
`mobee.ts`, `mobee-scan.ts`, `pluang.ts`, `pluang-scan.ts`,
`metadata.ts`, `market-pairs.ts`, `config.ts`, `types.ts`.
