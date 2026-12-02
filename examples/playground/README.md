# vector-tiles-demo

A demo and testbed for [`cesium-vector-tiles`](../../packages/cesium-vector-tiles).
It shows a full-window Cesium globe with a vector basemap, plus a panel to
change every option live.

It uses only the package's public API, plus `cesium` and `lil-gui`. It's meant
to move with the package to its own repository, as `examples/demo`.

## Run

```bash
pnpm demo            # from the repo root; http://localhost:5175
```

Raster CARTO tiles need an API key; vector tiles don't. To use the raster
swipe, set `VITE_CARTO_API_KEY` in `apps/vector-tiles-demo/.env.local`.

## What you can try

| Panel   | Controls                                                                                                                                                                                                                                                                                |
| ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Basemap | **Style:** Positron, Voyager, Dark Matter, or any MapLibre style URL with one vector source. **Swipe vs raster:** CARTO raster tiles (no labels) on the left, vector tiles on the right; drag the divider.                                                                              |
| Tiles   | **Screen-space error:** the globe's `maximumScreenSpaceError`. The default √½ picks the tile level MapLibre would. **Sharpness:** painted tile size.                                                                                                                                    |
| Labels  | Every `BasemapLabelOptions` value: street names, update while moving, fetch and placement intervals, preload margin, most labels.                                                                                                                                                       |
| View    | 2D, Columbus view or 3D. **Fly to:** preset places, including one across the antimeridian. **Device resolution**, **Lower while moving** (CSS-pixel resolution during camera motion), **OIT** (Cesium's order-independent translucency; reloads). **Frame rate:** Cesium's FPS counter. |

The top-left box shows the zoom the labels use (from `sceneView`), and the
painters' running totals: tiles painted, average paint time per tile, and
features per tile.

Settings that differ from the defaults, and the camera, are kept in the URL
hash. Copy the address to share an exact view.

## Notes

- The renderer is set up like OpenGeo's map: no sky box, sun, moon, FXAA or
  OIT, device-pixel resolution at rest and CSS pixels while moving.
- In dev, `window.demo` holds the widget, the `BasemapView` and the current
  basemap, for poking at from the console.

- The globe renders on demand (`requestRenderMode`). The frame rate counter
  only moves while something changes.
- In swipe mode the vector labels draw over both halves. The raster tiles are
  the no-label variants, so the halves compare line work, not text.
