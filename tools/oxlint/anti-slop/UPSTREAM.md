# anti-slop (vendored)

Opinionated Oxlint rules from <https://github.com/dmmulroy/anti-slop> (MIT, see
`LICENSE`). Upstream ships no npm package and asks to be vendored.

- Upstream commit: `63dbb09f73438e550a6991dc6d778f979ffbf183` (2026-11-20)
- Copied: `src/` without the `*.test.ts` files and without the opt-in Effect
  group (`src/effect/`, this repo does not use Effect).
- Loaded by `.oxlintrc.json` `jsPlugins`; it needs `@oxlint/plugins` at exactly
  the installed `oxlint` version (both pinned in the root `package.json`).
- **Works up to oxlint 1.96.0.** oxlint 1.97.0 crashes every file in
  `vendor/eslint-stylistic/padding-line-between-statements.ts` ("Error running JS
  plugin … reading 'start'" inside `sourceCode.getNodeByRangeIndex`, called by
  `isBlockLikeStatement`). Upstream has no fix yet (it pins oxlint 1.78), so stay
  on 1.96.0 until it does; re-check with `bun run lint` after a bump.

To update: copy upstream `src/` over this folder the same way, bump the commit
above, then `bun run lint`. Do not edit rule files in place; change severities
or options in `.oxlintrc.json`.
