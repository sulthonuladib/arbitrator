# syntax=docker/dockerfile:1

# ---------------------------------------------------------------------------
# Build
#
# One executable (`dist/arbitrator-engine`, entry src/index.ts).
# ---------------------------------------------------------------------------
# Bun 1.5.0 on Alpine: the executable is compiled natively for musl, which the
# runtime stage (plain Alpine) needs; native AOT (`--aot`) cannot cross-compile,
# so the builder must run on the target platform. Pin a digest
# (`oven/bun:1.5.0-alpine@sha256:…`) for a reproducible build.
FROM oven/bun:1.5.0-alpine AS builder
WORKDIR /app

COPY package.json bun.lock tsconfig.base.json tsconfig.json ./
COPY apps ./apps
COPY packages ./packages
# build.ts reads its compile options (`--aot`, `--target`) through this helper.
COPY scripts/compile-target.ts ./scripts/

RUN --mount=type=cache,target=/root/.bun/install/cache \
    bun install --frozen-lockfile

# `--aot` (experimental): JavaScript compiled to machine code at build time.
RUN cd apps/engine && bun run build --aot

# ---------------------------------------------------------------------------
# Runtime: plain Alpine. The compiled executable carries the Bun runtime and the
# program (bundle, or machine code with `--aot`), so neither bun nor
# node_modules is installed; Bun's musl build only needs the C++ runtime.
# ---------------------------------------------------------------------------
FROM alpine:3.21 AS runtime
RUN apk add --no-cache libstdc++ libgcc \
    && addgroup -S app && adduser -S -G app app
WORKDIR /app/apps/engine
ENV NODE_ENV=production

# The engine needs no database or RabbitMQ, only Redis, lister and sender.
COPY --from=builder /app/apps/engine/dist/arbitrator-engine ./dist/arbitrator-engine

# The production logger writes to $PWD/logs; the runtime user must own it.
RUN mkdir -p logs && chown app:app logs

USER app

CMD ["./dist/arbitrator-engine"]
