# packages/sdk

Eden Treaty HTTP client for the lister service. Exports `lister`, built from
lister's `App` type (`@arbitrator/lister/app`) — adding a route to lister makes
it available here with no codegen.

```ts
import { lister } from "@arbitrator/sdk";

const { data, error } = await lister.exchange.get({ query: { limit: -1 } });
if (error) throw error;
// data.data
```

## Facts

- Every call returns `{ data, error }` (`data` null on error, `error` null on
  success). Check `error` before using `data`.
- Base URL `LISTER_URL` (default `http://localhost:3001`), read through
  `@arbitrator/env-loader`.
- Call shapes: path params as a leading call (`lister.chain({ id }).patch(body)`),
  query under `{ query }`, body as first arg of post/patch/delete.
- `error` is Elysia's validation-aware union (`{ status, value }`); status can be
  a route status (404/409/500) or 422 schema failure; only some branches carry
  `value.message`.
- `formatEdenError(cause)` helper exported from `src/errors.ts` for formatted
  error strings.
- Used by ui, sender, receiver, cmc-collector, chain-metadata-collector.
- `elysia` is a devDependency so the treaty type resolves the same copy as
  lister; bump via the root `elysia` catalog.
- No real tests; the `test` script is a failing placeholder.
