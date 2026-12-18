# Contributing

Thanks for helping. Bug reports with a style and a camera position (a
playground link carries both) are the most useful thing you can send. For a
bigger change, open an issue first so we can agree on the approach.
[docs/roadmap.md](docs/roadmap.md) lists what's planned and where each piece
plugs in.

Everyone taking part follows the
[code of conduct](CODE_OF_CONDUCT.md).

## Setup

Node 22.18 or later and pnpm 10 (`corepack enable` picks the pinned version).

```bash
pnpm install
pnpm dev            # playground on http://localhost:5175
```

`pnpm install` also installs git hooks (lefthook): pre-commit runs Biome on
staged files and re-stages its fixes, and pre-push runs Biome, the typecheck
and the tests. Skip them once with `LEFTHOOK=0`.

## Before you open a pull request

```bash
pnpm verify         # Biome, typecheck, tests, build, package checks
```

Then look at the change in the playground, in 2D and 3D. Rendering and label
timing aren't covered by unit tests.

## Conventions

- **API.** Follow MapLibre's names and semantics where a MapLibre equivalent
  exists (`setPaintProperty`, `transformRequest`, `global-state`, …).
- **Boundaries.** `src/core/` must not import Cesium. The package depends only
  on `cesium` (a peer) and `@maplibre/maplibre-gl-style-spec`. Only worker
  code (`core/worker.ts`, `core/style.ts`) imports the style-spec at runtime;
  elsewhere, `import type` only, so it stays out of the main bundle.
- **TypeScript.** Relative imports carry their `.ts` extension; the build
  rewrites them. `erasableSyntaxOnly` is on, so no enums, namespaces or
  constructor parameter properties. No non-null assertions (`!`) in `src/`:
  narrow or throw a message.
- **Bounded caches.** Cesium's billboard atlas never frees images, so key
  images by something bounded (per glyph and style), never per label.
- **Tests** go in `packages/cesium-vector-tiles/tests/*.test.mjs` and run on
  the sources with `node --test`. A helper exported only for a test gets
  `@internal Exported for tests.` in its doc comment.
- **Lint.** Fix Biome findings rather than suppressing them. A suppression
  needs a reason: `// biome-ignore lint/<group>/<rule>: <why>`.
- **Commits** use [Conventional Commits](https://www.conventionalcommits.org/)
  (`feat:`, `fix:`, `perf:`, `refactor:`, `docs:`, `build:`, `ci:`, `test:`),
  with `!` for a breaking change.

## Changelog

A change users would notice gets a bullet under `## [Unreleased]` in
[packages/cesium-vector-tiles/CHANGELOG.md](packages/cesium-vector-tiles/CHANGELOG.md),
in the same pull request, under one of `Added`, `Changed`, `Deprecated`,
`Removed`, `Fixed` or `Security`. Write it for someone using the library:
what changed and how it shows. Start a breaking change with `**Breaking:**`.
Refactors, tests, CI and docs don't need one.

## Releasing

Releases are published from CI by
[`.github/workflows/release.yml`](.github/workflows/release.yml) when a
version tag is pushed:

1. Move the `## [Unreleased]` entries under `## [x.y.z] - YYYY-MM-DD`, and
   set `version` in `packages/cesium-vector-tiles/package.json` to match.
   While the version is 0.x, a breaking change bumps the minor version.
2. Open a pull request titled `release: vx.y.z` and merge it once CI
   passes. `main` requires the CI checks, so it can't be pushed to directly.
3. Tag the merged commit on `main` `vx.y.z` and push the tag.

The workflow checks that the tag, the package version and the changelog
agree, runs `pnpm verify` and `pnpm smoke`, publishes to npm with
provenance, and makes a GitHub release from the changelog section. A version
with a prerelease suffix (`0.2.0-beta.1`) is published under the `next`
dist-tag.

`pnpm smoke` packs the library, installs the tarball into fresh Vite and
webpack apps and checks that each emits the tile worker as its own file. Run
it locally after changing the build or the worker URL; it needs network
access.
