# vector-tiles-demo

A demo and testbed for [`cesium-vector-tiles`](../../packages/cesium-vector-tiles).
It shows a full-window Cesium globe with a vector basemap, plus a panel to
change every option live.

It uses only the package's public API, plus `cesium`, `lil-gui`, CodeMirror
and MapLibre's style-spec (for the style editor). It's meant
to move with the package to its own repository, as `examples/demo`.

## Run

```bash
pnpm demo            # from the repo root; http://localhost:5175
```

Raster CARTO tiles need an API key; vector tiles don't. To use the raster
swipe, set `VITE_CARTO_API_KEY` in `apps/vector-tiles-demo/.env.local`.

## What you can try

| Panel   | Controls                                                                                                                                                                                                                                                                                                                                  |
| ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Basemap | **Style:** Positron, Voyager, Dark Matter, or any MapLibre style URL with one vector source. **Swipe vs raster:** CARTO raster tiles (no labels) on the left, vector tiles on the right; drag the divider.                                                                                                                                |
| Tiles   | **Screen-space error:** the globe's `maximumScreenSpaceError`. The default √½ picks the tile level MapLibre would. **Paint for:** the `pixelRatio` tiles are painted at (the screen's, 1× or 2×).                                                                                                                                         |
| Labels  | Every `LabelOptions` value: street names, update while moving, fetch and placement intervals, preload margin, most labels. **Language:** switches label names through the style's `global-state`, without repainting tiles.                                                                                                               |
| View    | 2D, Columbus view or 3D. **Fly to:** preset places, including one across the antimeridian. **Tilted 3D view:** a pitched camera over a city. **Device resolution**, **Lower while moving** (CSS-pixel resolution during camera motion), **OIT** (Cesium's order-independent translucency; reloads). **Frame rate:** Cesium's FPS counter. |

## Style editor

**Basemap → Style editor…** opens a panel docked on the left (drag its
edge to resize). Every edit goes through `VectorTileLayer`'s public API and
draws live; ⌘/Ctrl+Z and ⌘/Ctrl+Shift+Z undo and redo, from the panel or
the map.

- **Layers** tab: the style's layers, top of the map first, grouped by map
  theme (labels, roads, boundaries, buildings, water, land, background),
  by source layer, or in plain draw order (drag rows to reorder). Each row
  has a visibility box and a colour swatch, and a badge when the layer is a
  label or isn't drawn by this renderer (with the reason). Group boxes show
  or hide a whole theme. Pick a layer to edit its zoom range, filter, and
  every layout and paint property in the MapLibre style reference: colours
  get a picker, numbers a slider or field, enums a list, and expressions a
  JSON field (`{ }` switches any property to JSON). Duplicate, delete and
  move layers from the inspector header.
- **JSON** tab: the whole style, or one layer, in CodeMirror. MapLibre's
  validator marks errors at their line as you type, and layers this
  renderer skips get a note. ⌘/Ctrl+Enter applies (`setStyle`, or
  `removeLayer` + `addLayer` for one layer); errors the workers report are
  marked the same way. Revert, Format, Open… (a local style file) and Save
  (download) are on the toolbar.

The editor uses CodeMirror 6 and `@maplibre/maplibre-gl-style-spec` (for
the property reference and validation), on top of the package's API.

The top-left box shows the zoom MapLibre would show at this camera, and the
painters' running totals (`layer.stats`): tiles painted, average paint time
per tile, and features per tile.

Settings that differ from the defaults, and the camera, are kept in the URL
hash. Copy the address to share an exact view.

## Notes

- The renderer is set up like OpenGeo's map: no sky box, sun, moon, FXAA or
  OIT, device-pixel resolution at rest and CSS pixels while moving.
- In dev, `window.demo` holds the widget and the current `VectorTileLayer`,
  for poking at from the console (e.g.
  `demo.layer.setPaintProperty("water", "fill-color", "#9cf")`).

- The globe renders on demand (`requestRenderMode`). The frame rate counter
  only moves while something changes.
- In swipe mode the vector labels draw over both halves. The raster tiles are
  the no-label variants, so the halves compare line work, not text.
