/**
 * Vector (MVT) basemaps for CesiumJS, drawn from a MapLibre style.
 *
 * Workers paint the style's background, fill and line layers into imagery
 * tiles; its symbol layers become labels placed on screen above the globe.
 * Load this entry lazily: it pulls in the vector code. `./options` and
 * `./declutter` are light entries for startup code.
 */
export type {
  BasemapLabelOptions,
  VectorBasemapOptions,
  VectorTileSharpness,
} from "./options.ts"
export { DEFAULT_VECTOR_OPTIONS } from "./options.ts"
export { sceneView } from "./scene-view.ts"
export type {
  CreateVectorBasemapOptions,
  VectorBasemap,
} from "./vector-basemap.ts"
export { createVectorBasemap } from "./vector-basemap.ts"
export type { BasemapView, LonLatBounds } from "./view.ts"
