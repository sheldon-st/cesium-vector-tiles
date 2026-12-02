# cesium-vector-tiles

Vector (MVT) basemaps for [CesiumJS](https://cesium.com/platform/cesiumjs/),
drawn from a [MapLibre style](https://maplibre.org/maplibre-style-spec/).

Private to this monorepo for now, as `@workspace/cesium-vector-tiles`. It is
written to be published later: it depends only on `cesium` (a peer) and
`@maplibre/maplibre-gl-style-spec`, never on other `@workspace/*` packages
(Fallow rule `vector-tiles-standalone`).

## How it draws

The approach follows OpenLayers' "hybrid" vector tile render mode:

- **Tiles**: an `ImageryProvider` whose tiles a pool of workers paints with
  `OffscreenCanvas`. The workers paint the style's `background`, `fill` and
  `line` layers into `ImageBitmap`s and transfer them back. Draping, 2D,
  Columbus view, 3D, imagery order and the tile cache all stay Cesium's.
  Tiles are fetched through Cesium's `Resource`, so they share its per-server
  request throttle. Zoom levels past the source's `maxzoom` reuse the decoded
  source tile.
- **Labels**: the style's `symbol` layers become label candidates, which are
  placed on screen above the globe. Point labels are an SDF `LabelCollection`.
  Street and river names are one rotated billboard per glyph along the line.
  One collision pass places them in MapLibre's priority order. They follow the
  camera while it moves, at a throttled rate.

## Use

```ts
import { createVectorBasemap, sceneView } from "@workspace/cesium-vector-tiles"
import { DEFAULT_VECTOR_OPTIONS } from "@workspace/cesium-vector-tiles/options"
import { ImageryLayer } from "cesium"

const basemap = await createVectorBasemap({
  styleUrl: "https://basemaps.cartocdn.com/gl/positron-gl-style/style.json",
  credit: "© OpenStreetMap contributors © CARTO",
  sharpness: "auto", // 2× tiles on dense screens
})
viewer.imageryLayers.add(new ImageryLayer(basemap), 0)
// The level MapLibre would pick (labels aren't in the tiles, so this is safe).
viewer.scene.globe.maximumScreenSpaceError = DEFAULT_VECTOR_OPTIONS.detail

basemap.showLabels(sceneView(viewer.scene), true, DEFAULT_VECTOR_OPTIONS.labels)
// later
basemap.destroy()
```

`createVectorBasemap` throws when the browser can't paint in workers or the
style can't load. Catch the error and fall back to raster tiles.

A working app with every option on a panel is in
[`apps/vector-tiles-demo`](../../apps/vector-tiles-demo) (`pnpm demo`).

### The view adapter

Labels need the view's zoom and bounds, through a `BasemapView`.
`sceneView(scene)` makes one from plain Cesium. An app that has its own
camera maths can supply its own instead, so labels agree with the rest of the
app:

```ts
const view: BasemapView = {
  scene: viewer.scene,
  zoom: () => zoomOf(viewer), // Web Mercator zoom in 256 px tiles
  bounds: () => viewBounds(viewer), // [west, south, east, north] in degrees
  onChange: (cb) => viewer.camera.changed.addEventListener(cb),
  onMoveEnd: (cb) => viewer.camera.moveEnd.addEventListener(cb),
}
```

In OpenGeo, `geo-cesium/src/vector-basemap.ts` builds it from the `MapEngine`.

### Options

Every option in `BasemapLabelOptions` can change live: call `showLabels` again
with new values.

| Option              | Default | Meaning                                                               |
| ------------------- | ------- | --------------------------------------------------------------------- |
| `updateWhileMoving` | `true`  | Fetch and place labels while the camera moves, not only when it stops |
| `updateInterval`    | 250     | Shortest time between label fetches while moving, ms                  |
| `placementInterval` | 120     | Shortest time between collision passes while moving, ms               |
| `preloadMargin`     | 0.5     | Extra area around the view to fetch, as a fraction of the view        |
| `maxLabels`         | 600     | Most labels on screen                                                 |
| `lineLabels`        | `true`  | Street and river names                                                |

## Entries

| Entry         | Contents                                                                                   | Load                                            |
| ------------- | ------------------------------------------------------------------------------------------ | ----------------------------------------------- |
| `.`           | `createVectorBasemap`, types                                                               | Lazily: brings in the provider, labels and pool |
| `./options`   | Option types and `DEFAULT_VECTOR_OPTIONS`                                                  | At startup                                      |
| `./declutter` | `CollisionGrid`, `RepeatGuard`, `ThrottledPass`, `makeHorizonTest`, for other label layers | At startup                                      |
| `./core`      | Engine-free decoding, styling, painting and the worker pool                                | For wrapping another engine                     |

`src/core/` must not import Cesium (Fallow rule
`vector-tiles-core-is-engine-free`). It contains:

- `mvt.ts`: a lazy, flat MVT decoder modelled on `ol/format/MVT`.
- `style.ts`: compiles a style with MapLibre's style-spec. This runs only in
  workers.
- `render.ts`: the painter.
- `labels.ts` and `line-labels.ts`: label candidates.
- `pool.ts` and `worker.ts`: the worker pool and the worker.

## Limits

- One vector source per style.
- No sprites or POI icons yet. Labels use the system UI font, not the style's
  glyph fonts.
- Fill patterns, `fill-extrusion`, `heatmap`, `hillshade` and `raster` layers
  are skipped.
- Labels lie in screen space. In 3D they don't follow the terrain under them.

## Tests

`pnpm test:vector-tiles` (Node's test runner on the TypeScript sources)
covers:

- decoding, style compiling and tile maths;
- label extraction and line anchors;
- line glyph placement, the collision grid and the repeat guard;
- tile cover of a view.

## Before publishing

- **Build**: compile to JavaScript and `.d.ts`. Workspace packages ship raw
  TypeScript. Keep the worker as `new URL("./worker.js", import.meta.url)`, so
  bundlers (Vite, webpack 5, esbuild, Rollup) emit it.
- **Name and metadata**: pick a name and add a license, repository and
  `files`.
- **Pitched 3D labels**: labels are sparse in a steeply pitched 3D view.
  Tiles are picked nearest the centre of the view's bounds, which is far from
  the camera.
- **Fonts and icons**: support style fonts and sprites.
- **Example**: move `apps/vector-tiles-demo` along as `examples/demo`.
