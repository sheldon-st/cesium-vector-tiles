# Changelog

All notable changes to `@artish-io/cesium-vector-tiles` are recorded here.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and the package uses [Semantic Versioning](https://semver.org/). While the
version is 0.x, a minor release may break the API.

## [Unreleased]

## [0.1.1] - 2026-12-17

No changes to the library. The first release published by npm trusted
publishing from GitHub Actions, without a stored token.

## [0.1.0] - 2026-12-17

First public release.

### Added

- `VectorTileLayer`: a MapLibre style in Cesium, added with `addTo(viewer)`
  and edited live with MapLibre's methods (`setPaintProperty`,
  `setLayoutProperty`, `setFilter`, `setLayerZoomRange`, `addLayer`,
  `removeLayer`, `moveLayer`, `setGlobalStateProperty`, `setStyle`). Edits
  are batched and validated, and repaint without the map going blank.
- `VectorTileImageryProvider` and `VectorTileLabels`, the two halves, for
  apps that manage imagery layers themselves.
- Tiles painted in a shared pool of module workers (`VectorTilePool`):
  `background`, `fill` and `line` layers, with expressions, filters, legacy
  functions and `global-state` from MapLibre's style-spec.
- Labels placed on screen in MapLibre's priority order: point labels, and
  street and river names along their lines. Tunable through `LabelOptions`.
- `transformRequest`, `font-faces` and a `fontFamily` hook for fonts, and
  `errorEvent` for style, unsupported-layer, tile and worker errors.
- Entries `./options` and `./declutter` (light, for startup code) and
  `./core` (engine-free, for wrapping another engine).
