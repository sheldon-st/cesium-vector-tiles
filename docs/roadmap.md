# Roadmap

Planned work after the first release (`VectorTileLayer`, live style edits).
Each section is written to become one GitHub issue: the problem, the
approach, where in the code it plugs in, and when it's done.

## 1. First-class 3D and terrain

**Problem.** The first release is tuned for 2D. In 3D:

- labels sit at height 0 and are drawn through terrain;
- a tilted view reads every label tile at the zoom of the screen centre, so
  near labels come from coarse tiles and the horizon from fine ones;
- labels don't shrink with distance.

Tiles themselves already drape on terrain and get coarser with distance,
because they are imagery.

**Approach.** Follow MapLibre's pitched-view behaviour.

- **Tile cover.** Pick label tiles per distance, like MapLibre's
  `coveringTiles`: start from the camera, and lower the zoom as the ground
  distance grows. Cap the tile count.
- **Heights.** Sample the terrain height for each label tile with
  `globe.getHeight`, cache it per tile, and refresh it on
  `terrainProviderChanged` and when terrain tiles finish loading. Labels then
  stand on the ground, and the depth test can come back with a small eye
  offset.
- **Distance.** Set `scaleByDistance` and `translucencyByDistance` from
  `text-pitch-alignment` and `text-rotation-alignment`.
- **Line labels.** Lift each glyph to the height of its path point.

**Pivot points.**

| What                         | Where now                                                                            |
| ---------------------------- | ------------------------------------------------------------------------------------ |
| A. Tile cover                | `tilesInView` and `BasemapView.focus()` (`vector-tile-labels.ts`, `scene-view.ts`)   |
| B. Heights                   | `toPlaced` builds `Cartesian3.fromDegrees(lon, lat)`; give it a `LabelHeight` source |
| C. Distance scaling          | `reconcile` in `vector-tile-labels.ts`, where each `Label` is created                |
| D. Line labels               | `pathPositions` and `LineLabelGlyphs`                                                |
| E. Tile detail with distance | Already Cesium's (screen-space error); no change                                     |

**Done when.**

- In the demo's "Tilted 3D view" with Cesium World Terrain, labels stand on
  the ground and none show through hills.
- Label density looks like MapLibre's at the same camera.
- The collision pass stays under 4 ms at p95 while panning.

## 2. Picking and `queryRenderedFeatures`

**Problem.** `pickFeatures` returns nothing, so Cesium's info box and
click-to-select don't work on vector basemaps or overlays.

**Approach.**

- Add a `query` worker message: the worker already holds decoded tiles. It
  hit-tests a tile pixel against the compiled style (fills by point in
  polygon, lines by distance under half the line width), in style order.
- `pickFeatures` returns `ImageryLayerFeatureInfo[]` with the style layer id,
  properties and geometry type.
- `VectorTileLayer.queryRenderedFeatures(windowPosition, { layers, filter })`
  covers labels too, through the placed label boxes.
- Add a `uniqueIdProperty` option, as in deck.gl, to match one feature across
  tiles. Highlighting comes later, through `feature-state`.

**Pivot points.** `WorkerRequest` in `core/types.ts` (add `query`),
`VectorTilePool.run`, and `VectorTileImageryProvider.pickFeatures`.

**Done when.** Clicking a park in the demo shows its properties in Cesium's
info box, in under 50 ms.

## 3. More sources

**Problem.** One vector source per style. Many styles add a second vector
source, a raster hillshade, or GeoJSON.

**Approach.**

- **Several vector sources.** `VectorSource` becomes a map by source id.
  Render and label jobs list the sources a tile needs, and the worker paints
  layers from each.
- **PMTiles.** A `TileSource` that reads byte ranges from one file, through
  the `pmtiles` package or a small reader of our own. It would be a
  `protocols` option, like MapLibre's `addProtocol`.
- **GeoJSON sources.** Tile them in the worker with `geojson-vt`, and update
  them live with `setData`.
- **Raster sources.** Draw them as their own Cesium imagery layer in style
  order. Cesium does this well already.

**Pivot points.** `loadVectorStyle` (`onlyVectorSource`),
`StyleRuntime.fetchSource`, the `source` field of `RenderJob`/`LabelJob`, and
`compileStyle`'s `source` option, which skips other sources today.

**Done when.** A Protomaps PMTiles basemap and a style with a hillshade source
both draw.

## 4. Icons and sprites

**Problem.** POI icons, road shields and `fill-pattern` need the style's
sprite.

**Approach.**

- Load `sprite` (JSON and PNG at 1× and 2×) once, on the main thread through
  `transformRequest` kinds `SpriteJSON` and `SpriteImage`, and hand the
  `ImageBitmap` to the workers.
- Workers paint patterns.
- Icons become billboards that use the collision grid with their text. Images
  are keyed per sprite image, which keeps Cesium's billboard atlas bounded.
- Add a `getImage(id)` hook for images missing from the sprite, like
  ol-mapbox-style.

**Pivot points.** `compileSymbol` skips icon-only layers. `LabelCandidate`
needs an `icon`. `glyph-images.ts` already keys bounded billboard images.

**Done when.** Positron's POI dots and Voyager's road shields show at the
right positions.

## 5. SDF glyph fonts

**Problem.** Text drawn with CSS fonts differs from MapLibre's glyph PBFs.
Some scripts need shaping that the style's fonts provide.

**Approach.** An optional entry (`./glyphs`) that loads the style's `glyphs`
ranges, builds an SDF atlas, and lays out text with MapLibre's shaping. It
plugs in at the same `fontFamily` and text seam, so the default stays light.

**Done when.** Labels match MapLibre's metrics to within a pixel, and line
labels in Arabic and Devanagari shape correctly.

## 6. Shared label collision

**Problem.** Two `VectorTileLayer`s (a basemap and an overlay) place labels
independently, so their labels overlap.

**Approach.** One collision grid per scene: a `LabelPlacer` that every
`VectorTileLabels` in the scene joins. Labels are placed in layer order and
then in MapLibre priority.

**Pivot points.** `VectorTileLabels.pass` and the `CollisionGrid` in
`declutter.ts`.

## 7. Label fade

**Problem.** Labels pop in and out while panning, unlike MapLibre's 300 ms
fade.

**Approach.** Keep removed labels for one fade, animating `fillColor` and
`outlineColor` alpha with a pre-render hook. New labels fade in the same way.
Fading needs continuous rendering only for its duration, so request renders
only while a fade runs.

**Done when.** Panning in the demo shows no popping, and frame time while
panning stays as it is.

## 8. Publishing

Done: the name (`@artish-io/cesium-vector-tiles`), the MIT license, the
build to JavaScript and `.d.ts` with the worker as its own file, the package
metadata, package checks in CI (publint, arethetypeswrong), CI against the
oldest and newest Cesium the peer range allows, a smoke test of the packed
tarball in Vite and webpack apps, a tag-driven release workflow with npm
provenance, and the playground on GitHub Pages.

Left:

- Extend the smoke test to load the worker in a headless browser. Today it
  checks that each bundler emits it as its own file.

## Smaller gaps

- `credentials` from `transformRequest` reach style and TileJSON requests
  only. Tiles go through Cesium's `Resource`, which has no `credentials`
  option, and font faces take only the URL. Fix: fetch tiles with `fetch` when
  `credentials` is set, keeping Cesium's request throttle around it.
- Workers measure text drawn with a `fontFamily` font the page loaded with a
  fallback font, so line labels in that font can be spaced slightly off. Fix:
  let `fontFamily` return a font URL too, loaded into the workers like
  `font-faces`.
