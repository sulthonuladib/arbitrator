# anti-slop (vendored)

Opinionated Oxlint rules from <https://github.com/dmmulroy/anti-slop> (MIT, see
`LICENSE`). Upstream ships no npm package and asks to be vendored.

- Upstream commit: `63dbb09f73438e550a6991dc6d778f979ffbf183` (2026-11-20)
- Copied: `src/` without the `*.test.ts` files and without the opt-in Effect
  group (`src/effect/`, this repo does not use Effect).
- Loaded by `.oxlintrc.json` `jsPlugins`; it needs `@oxlint/plugins` at exactly
  the installed `oxlint` version (both pinned in the root `package.json`).

To update: copy upstream `src/` over this folder the same way, bump the commit
above, then `bun run lint`. Do not edit rule files in place; change severities
or options in `.oxlintrc.json`.
