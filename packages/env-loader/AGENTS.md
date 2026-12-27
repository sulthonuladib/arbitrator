# packages/env-loader

Single typed environment surface for the monorepo. **Import `env` (or helpers)
instead of reading `process.env` / `Bun.env` anywhere else.**

```ts
import { env, amqpUrl, listerUrl, senderUrl } from "@arbitrator/env-loader";
env.DATABASE_URL; // string with dev default
amqpUrl(); // AMQP_URL -> RABBITMQ_URL -> localhost default
```

## Facts

- `src/index.ts` holds a zod schema for every variable the repo reads. Every
  variable has a dev default so a bare checkout works; secrets and venue keys are
  optional and collapse blank values to `undefined`, so callers skip that
  integration instead of failing.
- `env` is parsed once at import; invalid values throw listing offending fields.
- No dotenv loading here: Bun loads the `.env` in the current directory before
  the entry module runs (each app needs its own `apps/<name>/.env`).
- Adding a variable: add it to the schema here **and** root `.env.example` (and
  the app `.env.example` if relevant).
- Helpers: `env`, `amqpUrl()`, `listerUrl()`, `senderUrl()`, `Env` type.

Deps: `zod` (`catalog:core`).
