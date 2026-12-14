# syntax=docker/dockerfile:1

# ---------------------------------------------------------------------------
# Build
# ---------------------------------------------------------------------------
# Bun canary on Alpine: the executable is compiled natively for musl, which the
# runtime stage (plain Alpine) needs; native AOT (`--aot`) cannot cross-compile,
# so the builder must run on the target platform. `canary-alpine` moves with
# every canary release: pin a digest (`oven/bun:canary-alpine@sha256:…`) for a
# reproducible build.
FROM oven/bun:canary-alpine AS builder
WORKDIR /app

COPY package.json bun.lock tsconfig.base.json tsconfig.json ./
COPY apps ./apps
COPY packages ./packages
# build.ts reads its compile options (`--aot`, `--target`) through this helper.
COPY scripts/compile-target.ts ./scripts/

RUN --mount=type=cache,target=/root/.bun/install/cache \
    bun install --frozen-lockfile

# `--aot` (experimental): JavaScript compiled to machine code at build time.
RUN cd apps/lister && bun run build --aot

# ---------------------------------------------------------------------------
# One-off migration runner (drizzle-kit lives in the build stage's node_modules)
#
#   docker build -f apps/lister/Dockerfile --target migrate -t arbitrator-lister:migrate .
#   docker run --rm -e DATABASE_URL=... arbitrator-lister:migrate
# ---------------------------------------------------------------------------
FROM builder AS migrate
WORKDIR /app/apps/lister
ENV NODE_ENV=production

CMD ["bunx", "--bun", "drizzle-kit", "migrate"]

# ---------------------------------------------------------------------------
# Runtime: plain Alpine. The compiled executable carries the Bun runtime and the
# program (bundle, or machine code with `--aot`), so neither bun nor
# node_modules is installed; Bun's musl build only needs the C++ runtime.
# ---------------------------------------------------------------------------
FROM alpine:3.21 AS runtime
RUN apk add --no-cache libstdc++ libgcc \
    && addgroup -S app && adduser -S -G app app
WORKDIR /app
ENV NODE_ENV=production

COPY --from=builder /app/apps/lister/dist/arbitrator-lister ./arbitrator-lister

# The production logger writes to $PWD/logs; the runtime user must own it.
RUN mkdir -p /app/logs && chown app:app /app/logs

USER app
EXPOSE 3001

CMD ["./arbitrator-lister"]
