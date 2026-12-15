# apps/chain-metadata-collector

CLI that crawls each exchange's **own** API for coin → chain state (which
networks a coin is listed on, and whether withdraw/deposit is enabled on each),
then reconciles that into lister's `chain` + `chain_link` tables. This is the
data an operator otherwise looks up by hand on every venue while arbitraging;
`apps/cmc-collector` only learns that a market exists (and links it to `UNMPD`).

## Run

```bash
bun run scrape    # --scrape: crawl and write a snapshot to the data dir
bun run import    # --import: apply the stored snapshot to lister
bun run sync      # --all: scrape then import
bun run typecheck

# raw flags:
bun run src/index.ts --help
```

Options: `--only a,b` (restrict exchanges), `--no-canonicalize` (keep raw
labels), `--dry-run`, `--data-dir <path>`.

## Chain naming

`src/chains.ts` resolves an exchange's raw network label deterministically, in
order: a curated alias table → a **qualifier pass** → its own new chain.

- Qualifier pass strips network-kind suffixes and re-resolves: `LINEAETH` →
  `LINEA`, `KAVAEVM` → `KAVA`, `ZILLIQA 2` → `ZIL`,
  `KAVA_EVM_CO_CHAIN` → `KAVA`.
- **Etherlink is its own network**, not Tezos L1: Gate/KuCoin spell it
  `XTZEVM` / `XTZ EVM`, LBank `etherlink`, and all resolve to `ETHERLINK`.
  Never fold an `XTZ` EVM label onto `XTZ`; Gate and KuCoin list both Tezos
  and Etherlink for the same coin, and `XU3O8` has the same contract on both
  `XTZEVM` and `etherlink`.
- Some labels are too generic to resolve globally, so they are scoped to the
  venue that uses them (`EXCHANGE_CHAIN_ALIASES` in `src/chains.ts`): Gate
  `A` → EOS (Vaulta), `GAS` → NEO, `IP` → STORY, `M` → MEMECORE; LBank
  `EVM` → CFXEVM, `RELAY` → ENJ, `MINTSCAN` → SAGA. Passing `exchange` to
  `resolveChain` (the scrape does this) enables them.
- Bitcoin spellings fold onto `BTC`: `SEGWITBTC`, `BTC-Segwit`, `BTCBRC`,
  `BTCRUNES`, `BTCTAP`, `ORDIBTC`.
- Merges that look surprising but are correct: `NEO3` → `NEO` (N3 _is_ the
  current NEO network), `ZILLIQA 2` → `ZIL`.
- Deliberately **not** merged into their look-alike (genuinely distinct):
  `ARBNOVA`, `ETHW`, `MEGAETH`, `RBTC`, `LBTC`, `LIGHTNING`, `FRAXTAL`,
  `MOVEMENT`. `MERLBTC` is not a BTC variant but _is_ Merlin (`MERLIN`), and
  `SOVRBTC` is RSK (`RSK`); `BTRBTC` is Bitlayer (`BITLAYER`).
- Evidence-backed spellings from the chain review live in `CHAIN_ALIASES`
  (Gate/Bitget/Bybit/KuCoin/LBank network docs, contract addresses, explorers);
  `chains.test.ts` pins each mapping. Own networks that need no different
  canonical code are approved in the chain review; a new own-network label
  first seen in fresh data (e.g. Unichain, Cronos POS) gets a canonical alias
  so it is created known.
- Anything still unmatched becomes its own chain (raw label), reported
  `unmapped` for later review.

Getting this wrong fragments one network into many chains (the bug that
motivated the rules: 9 separate Bitcoin chains), so extend `CHAIN_ALIASES`
rather than trusting an LLM to merge.

## Exchanges

Adapters live in `src/exchanges/`, keyed by lister `exchange.slug`:

| slug             | endpoint                                                  | chains?        | auth          |
| ---------------- | --------------------------------------------------------- | -------------- | ------------- |
| `binance`        | `bapi/capital/v1/public/capital/getNetworkCoinAll`        | yes            | no            |
| `gate`           | `api.gateio.ws/api/v4/spot/currencies`                    | yes            | no            |
| `kucoin`         | `api.kucoin.com/api/v3/currencies`                        | yes            | no            |
| `bitget`         | `api.bitget.com/api/v2/spot/public/coins`                 | yes            | no            |
| `okx`            | `api/v5/asset/currencies` (signed) + keyless fee fallback | yes            | keys/optional |
| `bybit`          | `api.bybit.com/v5/asset/coin/query-info` (signed)         | yes            | keys          |
| `mexc`           | `api.mexc.com/api/v3/capital/config/getall`               | yes            | keys          |
| `indodax`        | `api/v2/capital/config/getall` (Trade API 2.0)            | chains w/ key  | keys          |
| `pintu`          | `api.pintu.co.id/v2/wallet/supportedCurrencies`           | yes (no state) | no            |
| `rekeningku-com` | `api.reku.id/v2/coins`                                    | coin-level     | no            |
| `mobee`          | `open-api.mobee.com/v1/currencies`                        | chains w/ key  | keys          |
| `lbank`          | `api.lbank.info/v2/assetConfigs.do` (per asset)           | yes            | no            |
| `tokocrypto`     | `tokocrypto.com/v1/capital/configs`                       | yes            | no            |
| `pluang`         | `financial-content-api.pluang.com/.../send-fee-list`      | yes (no state) | no            |

Slugs are lister's. Gate's CMC slug is `gate-io`; lister stores it as `gate`, so
the CLI accepts `gate-io` as an alias for `--only`. The CLI also accepts `reku`
and `rekeningku` as aliases for `rekeningku-com`.

Keyed endpoints are private/read-only and are recorded as `skipped` (not a
failure) when their keys are missing: MEXC (`MEXC_API_KEY`/`MEXC_API_SECRET`),
Bybit (`BYBIT_*`), Indodax (`INDODAX_API_KEY`/`INDODAX_API_SECRET`) and Mobee
(`MOBEE_API_KEY`/`MOBEE_API_SECRET`). Indodax falls back to public `api/pairs`
per coin when keyless; Mobee falls back to the public market summary. OKX uses
the signed API when `OKX_*` keys exist and otherwise the keyless web endpoint
`/v2/asset/withdraw/fee-amount-infos`, which lists network labels only (no
flags or contracts, so a listed network counts as open). Indodax without a key
and Mobee's public summary are coin-level and stay on `UNMPD`. LBank's spot
pair list omits some wallet assets (`COSTON`, `GMTO`, `MANCER`, `MARSMI`,
`TRUTH`); the scrape seeds `assetConfigs.do` with lister's known LBank symbols
so those are queried too.
Tokocrypto has no contract addresses, so its adapter joins Binance's keyless
network list on `(asset, network)` for contracts. Pluang/Pintu/Mobee publish no
enable flags on their network lists; a listed network counts as open.

Reku's `enablecreatewallet`/`enablesendfund` and Indodax's public
`is_maintenance` are coin-wide: the importer applies those flags to every chain
link of that market and seeds `UNMPD` when the market has none.

## How a row is imported

- Market matched by lister `market.exchangeSymbol`, falling back to the coin's
  canonical `symbol`, within the exchange.
- **Saved names first.** Before anything else the exchange's chain name is
  looked up in lister's `chain_alias` (`GET /chain-alias`), which the UI's
  _Chain review_ page writes when an operator assigns a name to a known chain
  (Bybit `ARBI` → `ARB`). A saved name always wins, so a reviewed name is never
  recreated; the sync only updates that link's flags/label/contract.
- Chain matched by code, else created from the label (`src/chains.ts` resolves
  the raw label deterministically — see _Chain naming_ above; anything unknown
  keeps the raw label and is reported `unmapped`).
- **Review state** (`chain.reviewStatus`): a chain that only unresolved names
  reach is created/marked `pending` and shows up in the Chain review; one a
  canonical rule or a saved name reaches is `known`. A single exchange's label
  that is the coin's own symbol also counts as known automatically (Gate `A`
  for Vaulta, `3ULL`, LBank `ACCES`). An operator's `approved` ("Keep") is
  never changed by a sync. So a new coin on a new network lands in the review
  on its own, and nothing already reviewed comes back.
- Multiple labels of one coin that resolve to the same chain are merged:
  flags are OR-ed open, the exchange's raw labels are joined into
  `chain_link.network`, and the first contract becomes `chain_link.contract`.
- Chain link created, or its flags/`network`/`contract` updated.
- A market's `UNMPD` placeholder link is **never removed by default**. It means
  "chain not yet verified" and is the operator's job to clear, because only they
  can confirm two venues settle on the same network (a coin-level venue such as
  Reku, or Indodax without its key, publishes no chain data, so it stays on
  `UNMPD`). `--replace-unmapped` opts into deleting it. Nothing else is ever
  deleted.

## Cross-exchange analysis (`--analyze`)

Reads the snapshot and builds a union-find over `(exchange, label)` nodes to
propose which labels are the same network, then writes
`data/network-equivalence.json` (read-only; never touches lister). Signals,
strongest first:

1. **contract address** — same coin + same address across labels. Omnichain
   tokens (e.g. `ZRO`) reuse one address across chains, so a bucket is trusted
   only when its labels resolve to **at most one** canonical chain; otherwise it
   is ignored.
2. **canonical rules** — `BEP20→BSC`, `LINEAETH→LINEA`, `SEGWITBTC→BTC`, …
3. **name equality** — identical up to case/punctuation.

Merges backed only by name are flagged for review. This is the tool for "is
folder X's `AVAX_C` the same as Binance's `AVAXC`?" — it answers with the
evidence, not a guess.

## Notes

- Snapshots land in `apps/chain-metadata-collector/data/` (gitignored).
- `UNMPD` is shared with `apps/cmc-collector` so both agree on the placeholder.
- Extend `src/chains.ts`'s `CHAIN_ALIASES` as scrape reports surface mismatches.
- Import requires lister (`LISTER_URL`, default `http://localhost:3001`) and goes
  through `@arbitrator/sdk`.

Files: `index.ts` (CLI), `scrape.ts`, `import.ts`, `analyze.ts`, `lister.ts`,
`chains.ts`, `storage.ts`, `report.ts`, `http.ts`, `config.ts`, `types.ts`.
