# cesium-vector-tiles

[![CI](https://github.com/sheldon-st/cesium-vector-tiles/actions/workflows/ci.yml/badge.svg)](https://github.com/sheldon-st/cesium-vector-tiles/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/@artish-io/cesium-vector-tiles.svg)](https://www.npmjs.com/package/@artish-io/cesium-vector-tiles)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

Draw [MapLibre styles](https://maplibre.org/maplibre-style-spec/) in
[CesiumJS](https://cesium.com/platform/cesiumjs/). Vector (MVT) tiles are
painted off the main thread and draped on the globe like any imagery, and
labels are placed on screen above it, the way MapLibre places them.

```ts
import { VectorTileLayer } from "@artish-io/cesium-vector-tiles"

const layer = await VectorTileLayer.fromStyle(
  "https://basemaps.cartocdn.com/gl/positron-gl-style/style.json",
)
layer.addTo(viewer)
layer.setPaintProperty("water", "fill-color", "#9cf")
```

The map data comes from whoever serves the style, under their terms. The
example uses CARTO's basemaps, which need a
[license](https://carto.com/basemaps) for some uses;
[OpenFreeMap](https://openfreemap.org/) serves styles without a key. The
style's attribution shows in Cesium's credits.

**[Try the playground →](https://sheldon-st.github.io/cesium-vector-tiles/)**
Every option on a panel, and a style editor.

> **Status:** early. The API follows MapLibre's and should hold, but expect
> changes before 1.0.

## Why

Cesium doesn't read MapLibre styles. Its own `MVTDataProvider` is
experimental, turns tiles into 3D Tiles styled with `Cesium3DTileStyle`, and
has no labels. The other common route runs a whole MapLibre GL map inside an
imagery provider: that costs a second WebGL context and frame time, and bakes
labels into tiles, where they stretch with the tile and get cut at its edges.

This library keeps the MapLibre style as the source of truth. It paints tiles
in workers, using MapLibre's own style-spec library for expressions and
filters, and places labels itself so they stay crisp and never get clipped.

## Install

```bash
npm install @artish-io/cesium-vector-tiles cesium
```

`cesium` (1.147 or later) is a peer dependency. The library ships as ES
modules with TypeScript types. Its tile painters are module workers that your
bundler emits: Vite, webpack 5, Rollup and esbuild all handle it. For a
strict CSP or a CDN, you can supply the worker yourself (see
[Workers](packages/cesium-vector-tiles/README.md#workers)).

## Usage

The whole style, editable live:

```ts
import {
  MAPLIBRE_SCREEN_SPACE_ERROR,
  VectorTileLayer,
} from "@artish-io/cesium-vector-tiles"

// Pick the tile level MapLibre would; Cesium's default blurs line work.
viewer.scene.globe.maximumScreenSpaceError = MAPLIBRE_SCREEN_SPACE_ERROR

const layer = await VectorTileLayer.fromStyle(styleUrl, {
  transformRequest: (url, kind) => ({ url, headers: { Authorization: token } }),
  labels: { maxLabels: 400 },
})
layer.addTo(viewer, { index: 0 }) // under your other imagery
layer.errorEvent.addEventListener((error) => console.warn(error.message))

layer.setFilter("roads", ["==", ["get", "class"], "motorway"])
layer.setGlobalStateProperty("lang", "de") // labels only; tiles stay
await layer.setStyle(otherStyleUrl) // repaints only what changed
```

`fromStyle` rejects with a `VectorTileError` when the browser can't paint in
workers or the style can't load, so you can fall back to raster imagery.

If you manage imagery layers yourself, use the two halves directly:
`VectorTileImageryProvider` for the tiles and `VectorTileLabels` for the
labels. The [package README](packages/cesium-vector-tiles/README.md) has the
full API, every option, fonts, workers and the entry points.

## How it works

The design follows OpenLayers' "hybrid" vector tile mode: geometry goes into
raster tiles, text stays vector.

```text
 main thread                                     worker pool
 ───────────                                     ───────────
 VectorTileLayer                                  worker 1 … n
  ├─ StyleRuntime   ── source tile bytes ──────▶  decode MVT (kept in an LRU)
  │   loads the style,                            compile the style
  │   fetches tiles via Cesium's Resource         (MapLibre style-spec)
  │                 ◀── ImageBitmap ────────────  paint background, fill, line
  ├─ VectorTileImageryProvider                     on an OffscreenCanvas
  │   hands bitmaps to Cesium as imagery
  │                 ◀── label candidates ───────  read symbol layers
  └─ VectorTileLabels
      collision pass in MapLibre's priority order,
      point labels as SDF labels,
      line labels as one rotated glyph per billboard
```

- **Tiles are imagery.** Cesium keeps doing what it's good at: draping on
  terrain, 2D, Columbus view and 3D, layer order, caching, and its request
  throttle. Zoom levels past the source's `maxzoom` reuse the decoded tile.
- **Workers do the heavy work.** Each source tile goes to one worker, chosen
  by its key, so overzoomed tiles, labels and every style that reads the
  source share one decoded copy. MapLibre's style-spec library only ever
  loads in the workers.
- **Labels live on screen.** Symbol layers become label candidates. On the
  main thread, one collision pass places them in MapLibre's order (layer,
  `symbol-sort-key`, feature order), throttled while the camera moves.
  Street and river names follow their lines glyph by glyph, because Cesium's
  `Label` can't rotate.
- **Edits are cheap.** `style-change.ts` works out on the main thread whether
  an edit touches tiles, labels or the source. Edits made in the same task
  are batched, validated in the workers, and an invalid one is dropped. A
  tile repaint adds a new imagery layer above the old one and removes the old
  one once its tiles load, so the map never blanks.

`src/core/` has no Cesium imports. It loads styles, decodes tiles, compiles
styles, paints and runs the worker pool, so another engine could wrap it.
`src/` adds the Cesium side on top. It's published as the `./core` entry.

## Limits

- One vector source per style. Layers that read other sources are skipped.
- No sprites or icons yet. Fill patterns and `circle`, `fill-extrusion`,
  `heatmap`, `hillshade` and `raster` layers are skipped, and each one is
  reported once on `errorEvent`.
- No feature picking yet.
- 3D works but is tuned for 2D. Labels sit at height 0, so they show through
  terrain.

All of these are planned. [docs/roadmap.md](docs/roadmap.md) describes each
one, with the approach and where it plugs into the code.

## Repository layout

```text
packages/cesium-vector-tiles/   the library (published to npm)
  src/core/                     engine-free: loading, decoding, styling, painting, worker pool
  src/                          the Cesium side: imagery provider, labels, VectorTileLayer
  tests/                        Node tests, run on the TypeScript sources
examples/playground/            Vite app: every option on a panel, plus a style editor
docs/roadmap.md                 planned work
```

## Development

You need Node 22.18 or later (`.node-version` pins 24) and pnpm 10
(`corepack enable` picks the pinned version).

```bash
pnpm install        # also installs git hooks and links Cesium's assets into the playground
pnpm dev            # playground on http://localhost:5175, using the library's sources
pnpm test           # unit tests (Node's test runner, no build needed)
pnpm typecheck
pnpm check          # Biome lint and format; `pnpm check --write` fixes
pnpm build          # library dist/ and playground build
pnpm smoke          # the packed tarball in fresh Vite and webpack apps
pnpm verify         # what CI runs, except the smoke test
```

The playground imports the library's TypeScript sources directly, so edits
reload without a build. `USE_DIST=1 pnpm --filter playground build` builds it
against `dist/` instead, as an npm user would get it.

Map behaviour (repaints without blank frames, edit batching, label timing)
isn't covered by unit tests, so check it in the playground. Settings and the
camera are kept in the URL hash, which makes a view easy to share in an
issue.

See [CONTRIBUTING.md](CONTRIBUTING.md) for conventions and the release steps.

## License

[MIT](LICENSE) © Stephen Sheldon
