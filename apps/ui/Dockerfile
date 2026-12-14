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

# The UI imports the `@arbitrator/*` workspace packages directly from source, so
# the build context is the whole monorepo.
COPY package.json bun.lock tsconfig.base.json tsconfig.json ./
COPY apps ./apps
COPY packages ./packages
# build.ts reads its compile options (`--aot`, `--target`) through this helper.
COPY scripts/compile-target.ts ./scripts/

# Let the build scripts find workspace binaries (tailwindcss) in node_modules.
ENV PATH="/app/node_modules/.bin:${PATH}"
RUN --mount=type=cache,target=/root/.bun/install/cache \
    bun install --frozen-lockfile

# Builds Tailwind + browser scripts into ./public and the server into ./dist.
# `--aot` (experimental): JavaScript compiled to machine code at build time.
RUN cd apps/ui && bun run build --aot

# ---------------------------------------------------------------------------
# Runtime: plain Alpine. The compiled executable carries the Bun runtime and the
# program (bundle, or machine code with `--aot`), so neither bun nor
# node_modules is installed; Bun's musl build only needs the C++ runtime.
# ---------------------------------------------------------------------------
FROM alpine:3.21 AS runtime
RUN apk add --no-cache libstdc++ libgcc \
    && addgroup -S app && adduser -S -G app app
WORKDIR /app/apps/ui
ENV NODE_ENV=production

COPY --from=builder /app/apps/ui/dist/arbitrator-ui ./dist/arbitrator-ui
COPY --from=builder /app/apps/ui/public ./public

# The production logger writes to $PWD/logs; the runtime user must own it.
RUN mkdir -p logs && chown app:app logs

USER app
EXPOSE 3000

# `--cluster` tells src/main.ts the client assets are already built, so it skips
# the runtime Tailwind/esbuild step.
CMD ["./dist/arbitrator-ui", "--cluster"]
