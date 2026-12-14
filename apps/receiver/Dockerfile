# syntax=docker/dockerfile:1

# ---------------------------------------------------------------------------
# Build
#
# One executable (`dist/arbitrator-receiver`, entry src/bin.ts): by default the src/main.ts
# supervisor, which re-runs the same executable as one worker per CPU.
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
RUN cd apps/receiver && bun run build --aot

# ---------------------------------------------------------------------------
# Runtime: plain Alpine. The compiled executable carries the Bun runtime and the
# program (bundle, or machine code with `--aot`), so neither bun nor
# node_modules is installed; Bun's musl build only needs the C++ runtime.
# ---------------------------------------------------------------------------
FROM alpine:3.21 AS runtime
RUN apk add --no-cache libstdc++ libgcc \
    && addgroup -S app && adduser -S -G app app
WORKDIR /app/apps/receiver
ENV NODE_ENV=production

# One executable for both roles (src/bin.ts): the supervisor re-runs it as its
# workers (`--worker`). The receiver needs no database, only RabbitMQ, Redis and
# lister.
COPY --from=builder /app/apps/receiver/dist/arbitrator-receiver ./dist/arbitrator-receiver

# The production logger writes to $PWD/logs; the runtime user must own it.
RUN mkdir -p logs && chown app:app logs

USER app

CMD ["./dist/arbitrator-receiver"]
