# packages/logger

Thin winston wrapper. Use `createLogger(title)` — don't construct a winston
logger directly in an app.

```ts
import { createLogger } from "@arbitrator/logger";
const logger = createLogger("arbitrator/my-app");
```

## Facts

- Always logs colorized to console (label = `title`, timestamp, metadata).
- With `NODE_ENV=production` it **also** writes a file transport at
  `${process.cwd()}/logs/<title>.log` (dir gitignored; path depends on cwd, so
  run services from their app directory — Dockerfiles do).
- Level: `info` in production, `debug` otherwise.
- Default export `logger` titled `arbitrator`.

Deps: `winston` (`catalog:tools`), `@arbitrator/env-loader`.
