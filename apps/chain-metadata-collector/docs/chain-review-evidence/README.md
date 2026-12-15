# Chain review evidence (2026-12-16)

Research dossiers for the 177 chains pending in lister at the start of the
session. These are the evidence behind the aliases and tests in
`src/chains.ts` / `src/chains.test.ts`; the follow-up plan is tracked in
GitHub issues #23-#31 (tracker #31). The local database was rolled back to the
pre-session state after the run; the fully-synced chain tables were not
committed.

- `result-gate.json`, `result-lbank.json`, `result-kucoin.json` — one entry per
  pending chain: decision (`merge` / `own` / `pending`), target, evidence and
  source URLs.
- `pending-with-coins.tsv` — the starting pending list from lister.
- `final-merges.tsv` — the 50 chains merged via `POST /chain-alias` after
  reconciling conflicting canonical choices.
- `own-approvals.tsv` — the 125 own networks approved (and renamed) via
  `PATCH /chain/:id`.

Two pending chains were deliberately left for the operator: `MOVEMENT` and
`SCLEGACY`. See the GitHub issues for the evidence on those and the
out-of-scope findings (`ESC` label collision, `TERRA`/`LUNA` duplicate).
