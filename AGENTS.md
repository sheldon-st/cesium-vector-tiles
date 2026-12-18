# AGENTS.md

Context for coding agents. README.md explains the architecture;
CONTRIBUTING.md has the conventions. Keep this file short.

## Layout

- `packages/cesium-vector-tiles/`: the library, published as
  `@artish-io/cesium-vector-tiles`. `src/core/` is engine-free (never import
  `cesium` there); `src/` is the Cesium side. Tests are
  `tests/*.test.mjs`, run by Node on the TypeScript sources.
- `examples/playground/`: Vite app that uses only the public API. It resolves
  the library to `src/` through the `@artish-io/source` export condition.
- `docs/roadmap.md`: planned work with pivot points in the code.

## Commands

```bash
pnpm install
pnpm dev                 # playground, :5175
pnpm test                # all tests; one file: node --test packages/cesium-vector-tiles/tests/mvt.test.mjs
pnpm typecheck
pnpm check               # Biome; --write applies safe fixes
pnpm build               # dist/ + playground
pnpm smoke               # packed tarball in fresh Vite and webpack apps (network)
pnpm verify              # what CI runs (except smoke)
```

## Rules

- Commits are authored as `Stephen Sheldon <sheldon.st@northeastern.edu>`
  (set in this clone's git config). Don't change it.
- Conventional Commits. A user-visible change adds a bullet under
  `## [Unreleased]` in `packages/cesium-vector-tiles/CHANGELOG.md`.
- Don't hand-edit `version` or publish to npm unless asked.
- Public API follows MapLibre names and semantics.
- No `!` non-null assertions in `src/`; Biome suppressions need a reason.
- The build (`scripts/build.mjs`) rewrites the worker URL in
  `dist/core/pool.js` from `./worker.ts` to `./worker.js`. Keep the
  `new URL("./worker.ts", import.meta.url)` form in `core/pool.ts`.
