# @artish-io/cesium-vector-tiles

[MapLibre styles](https://maplibre.org/maplibre-style-spec/) in
[CesiumJS](https://cesium.com/platform/cesiumjs/): vector (MVT) tiles painted
in workers as an imagery layer, with labels placed on screen above the globe.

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

Source, playground and roadmap:
[github.com/sheldon-st/cesium-vector-tiles](https://github.com/sheldon-st/cesium-vector-tiles).
The repository README explains how it works; this page is the API reference.

## Install

```bash
npm install @artish-io/cesium-vector-tiles cesium
```

`cesium` (1.147 or later) is a peer dependency. The only other dependency is
`@maplibre/maplibre-gl-style-spec`, which loads only in the workers.

## Why

Cesium's own `MVTDataProvider` (experimental) turns MVT into 3D Tiles styled
with `Cesium3DTileStyle`. It has no labels, and Cesium doesn't plan to support
MapLibre styles. Libraries that run MapLibre GL inside an imagery provider cost
a WebGL context and frame time, and bake labels into tiles, where they stretch
and get cut at tile edges. This package keeps the MapLibre style as the source
of truth, paints off the main thread, and places labels the way MapLibre does.

## How it draws

The approach follows OpenLayers' "hybrid" vector tile render mode:

- **Tiles**: an `ImageryProvider` whose tiles a pool of workers paints with
  `OffscreenCanvas`. The workers paint the style's `background`, `fill` and
  `line` layers into `ImageBitmap`s and transfer them back.
  - Draping (terrain included), 2D, Columbus view, 3D, imagery order and the
    tile cache all stay Cesium's.
  - Tiles are fetched through Cesium's `Resource`, so they share its
    per-server request throttle.
  - Zoom levels past the source's `maxzoom` reuse the decoded source tile.
- **Labels**: the style's `symbol` layers become label candidates, placed on
  screen above the globe.
  - Point labels are an SDF `LabelCollection`.
  - Street and river names are one rotated billboard per glyph along the line.
  - One collision pass places them in MapLibre's priority order.
  - They follow the camera while it moves, at a throttled rate.
- **Styles**: compiled in the workers with MapLibre's own style-spec library,
  so expressions, filters, legacy functions and `global-state` behave as in
  MapLibre. The library never loads on the main thread.

## Use

### `VectorTileLayer`: the whole style, editable

```ts
const layer = await VectorTileLayer.fromStyle(styleUrlOrObject, {
  transformRequest: (url, kind) => ({ url, headers: { Authorization: token } }),
  labels: { maxLabels: 400 }, // or false
})
layer.addTo(viewer) // a Viewer, a CesiumWidget, or { scene, imageryLayers }
layer.addTo(viewer, { index: 0 }) // under everything else
layer.errorEvent.addEventListener((error) =>
  console.warn(error.kind, error.message),
)
```

`fromStyle` rejects with a `VectorTileError` when the browser can't paint in
workers (`supportsVectorTiles()`) or the style can't load. Catch it and fall
back to raster imagery.

Editing uses MapLibre's method names and semantics:

| Method                                                                                   | Redraws                    |
| ---------------------------------------------------------------------------------------- | -------------------------- |
| `setPaintProperty(id, name, value)`, `setLayoutProperty(…)`                              | Tiles or labels, by layer  |
| `setFilter(id, filter)`, `setLayerZoomRange(id, min, max)`                               | Tiles or labels, by layer  |
| `addLayer(layer, beforeId)`, `removeLayer(id)`, `moveLayer(id, beforeId)`                | Tiles or labels, by layer  |
| `setGlobalStateProperty(key, value)`                                                     | Only layers that read it   |
| `await setStyle(urlOrObject, { baseUrl })`                                               | What changed; tiles reused |
| `getStyle()`, `getLayer(id)`, `getPaintProperty(…)`, `getFilter(id)`, `getGlobalState()` | —                          |

- Edits made in the same task are drawn together, and a burst (a colour picker
  being dragged) paints only the latest value.
- Workers validate each edit first. An invalid one raises `errorEvent` (kind
  `"style"`) and is dropped; the last good style stays.
- Tiles repaint without the map going blank: a new imagery layer goes in above
  the current one, and the old one is removed once the new tiles have loaded.
  So `layer.imageryLayer` changes on each repaint; its appearance (`alpha`,
  `splitDirection`, …) carries over.
- Label-only edits refetch labels and leave tiles alone.

Other members: `show`, `labels` (the `VectorTileLabels`), `imageryLayer`,
`credit`, `stats`, `idle()` (resolves once edits reach the workers), `remove()`
(take it off the map; `addTo` again later), `destroy()`.

### The parts: `VectorTileImageryProvider` and `VectorTileLabels`

For hosts that manage imagery layers themselves:

```ts
const provider = await VectorTileImageryProvider.fromStyle(styleUrl)
viewer.imageryLayers.add(new ImageryLayer(provider), 0)
const labels = new VectorTileLabels(viewer.scene, provider, {
  lineLabels: false,
})
// later
labels.destroy()
provider.destroy() // Cesium doesn't destroy providers
```

A provider draws one fixed style. Cesium caches painted tiles per imagery
layer, so live edits need `VectorTileLayer`, which swaps layers.

### Options

`fromStyle` options (both classes):

| Option             | Default                | Meaning                                                                                                                          |
| ------------------ | ---------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `transformRequest` | none                   | `(url, kind) => url \| { url, headers, credentials } \| undefined`, as in MapLibre. Kinds: `Style`, `Source`, `Tile`, `FontFace` |
| `baseUrl`          | the page               | Resolves relative URLs in a style object                                                                                         |
| `pixelRatio`       | `devicePixelRatio`     | Above 1, tiles are painted at 1024 px instead of 512                                                                             |
| `credit`           | the source attribution | Attribution                                                                                                                      |
| `fontFamily`       | none                   | `(fontName) => cssFamily`, e.g. `"Open Sans Bold"` → `'"Inter"'`. Load the web font yourself                                     |
| `globalState`      | the style's `state`    | Initial `global-state` values                                                                                                    |
| `workers`          | a shared pool          | A `VectorTilePool` to size it or supply the worker; see below                                                                    |
| `maximumLevel`     | 22                     | Deepest imagery level                                                                                                            |
| `labels`           | `true`                 | `VectorTileLayer` only: label options, or `false`                                                                                |

`transformRequest` applies in full to `Style` and `Source` requests. `Tile`
requests take its URL and headers (Cesium's `Resource` has no `credentials`),
and `FontFace` requests take only its URL.

Label options (`LabelOptions`), all live through `labels.setOptions(…)`:

| Option              | Default | Meaning                                                               |
| ------------------- | ------- | --------------------------------------------------------------------- |
| `updateWhileMoving` | `true`  | Fetch and place labels while the camera moves, not only when it stops |
| `updateInterval`    | 250     | Shortest time between label fetches while moving, ms                  |
| `placementInterval` | 120     | Shortest time between collision passes while moving, ms               |
| `preloadMargin`     | 0.5     | Extra area around the view to fetch, as a fraction of the view        |
| `maxLabels`         | 600     | Most labels on screen                                                 |
| `lineLabels`        | `true`  | Street and river names                                                |

### Sharpness

Set `scene.globe.maximumScreenSpaceError = MAPLIBRE_SCREEN_SPACE_ERROR` (√½).
Cesium then picks the tile level MapLibre would for 512 px tiles. Cesium's
default (2) draws tiles up to 4× their design size, which blurs line work.
Labels aren't in the tiles, so they keep their size either way.

### Fonts

Labels are drawn by the browser, not from the style's SDF glyph PBFs.

- Fonts the style lists in [`font-faces`](https://maplibre.org/maplibre-style-spec/font-faces/)
  are loaded as web fonts, in the page and in the workers (which measure text).
  Faces with a `unicode-range` are added, and the browser fetches the ranges it
  needs.
- Other names (`"Open Sans Semibold Italic"`) map to CSS by splitting off
  weight and style words: `600 italic "Open Sans", system-ui, sans-serif`.
- `fontFamily` maps names to families you load yourself, e.g. with
  [Fontsource](https://fontsource.org/):

  ```ts
  import "@fontsource/montserrat/500.css"
  fontFamily: (name) => (name.startsWith("Montserrat") ? '"Montserrat"' : undefined)
  ```

  Workers can't see page fonts, so they measure such text with a fallback, and
  line labels may be spaced slightly off. `font-faces` don't have this problem.

### Workers

Every layer shares one pool by default (cores − 1, at most 4 workers), and
decoded tiles are shared by layers reading the same source. Pass your own:

```ts
const workers = new VectorTilePool({
  workers: 2,
  // When the bundled worker URL can't be used (strict CSP, a CDN):
  createWorker: () =>
    new Worker("/assets/vector-tiles-worker.js", { type: "module" }),
})
await VectorTileLayer.fromStyle(style, { workers })
```

The default worker is `new Worker(new URL("./worker.js", import.meta.url), { type: "module" })`.
Vite, webpack 5, esbuild and Rollup emit it. If your setup doesn't, bundle
`dist/core/worker.js` into one file, serve it, and pass `createWorker`.

## Entries

| Entry         | Contents                                                                                    | Load                              |
| ------------- | ------------------------------------------------------------------------------------------- | --------------------------------- |
| `.`           | `VectorTileLayer`, `VectorTileImageryProvider`, `VectorTileLabels`, `VectorTilePool`, types | Lazily: brings in the vector code |
| `./options`   | `LabelOptions`, `DEFAULT_LABEL_OPTIONS`, `MAPLIBRE_SCREEN_SPACE_ERROR`                      | At startup                        |
| `./declutter` | `CollisionGrid`, `RepeatGuard`, `ThrottledPass`, `makeHorizonTest`, for other label layers  | At startup                        |
| `./core`      | Engine-free loading, styling, painting and the worker pool                                  | For wrapping another engine       |

`src/core/` never imports Cesium. It contains:

- `load.ts`, `request.ts`: style and TileJSON loading, `transformRequest`.
- `mvt.ts`: a lazy, flat MVT decoder modelled on `ol/format/MVT`.
- `style.ts`: compiles a style with MapLibre's style-spec. Runs only in
  workers.
- `style-change.ts`: what an edit invalidates (tiles, labels, source), worked
  out on the main thread without the style-spec library.
- `render.ts`: the painter. `labels.ts`, `line-labels.ts`: label candidates.
  `fonts.ts`: font names to CSS.
- `pool.ts`, `worker.ts`: the worker pool and the worker.

The Cesium side: `style-runtime.ts` (one style in the pool: fetching,
painting, edits), `imagery-provider.ts`, `vector-tile-labels.ts`,
`vector-tile-layer.ts`, and `scene-view.ts` (zoom, bounds and focus from a
scene).

## Limits

- One vector source per style. Layers of other sources are skipped.
- No sprites or POI icons. Fill patterns, `circle`, `fill-extrusion`,
  `heatmap`, `hillshade` and `raster` layers are skipped. Each skipped layer is
  reported once on `errorEvent` (kind `"unsupported"`).
- No feature picking yet: `pickFeatures` returns nothing.
- 3D works, but is tuned for 2D: labels sit at height 0 (shown through
  terrain), and a tilted view reads label tiles at one zoom.

## Tests

`pnpm test` runs Node's test runner on the TypeScript sources. It covers:

- decoding, style compiling (global state, visibility expressions, other
  sources), and tile maths;
- style loading, `transformRequest`, fonts;
- what edits invalidate;
- label extraction, line anchors, glyph placement, the collision grid and the
  repeat guard;
- tile cover of a view, flat and tilted.

Map behaviour (repaints without blank frames, edit batching, label timing) is
checked in the [playground](https://github.com/sheldon-st/cesium-vector-tiles/tree/main/examples/playground),
which has every option and a style editor on a panel.

## License

MIT
