/**
 * MapLibre styles in CesiumJS: vector (MVT) tiles painted in workers as an
 * imagery layer, labels placed on screen above the globe.
 *
 * - `VectorTileLayer`: the whole style, added to a viewer, editable live.
 * - `VectorTileImageryProvider` and `VectorTileLabels`: the parts, for hosts
 *   that manage imagery layers themselves.
 *
 * Load this entry lazily: it pulls in the vector code. `./options` and
 * `./declutter` are light entries for startup code.
 */
export type {
  FilterSpecification,
  LayerSpecification,
} from "@maplibre/maplibre-gl-style-spec"
export type {
  FontFamilyResolver,
  RequestParameters,
  ResourceKind,
  TransformRequest,
  VectorStyle,
  VectorTileErrorKind,
  VectorTilePoolOptions,
  VectorTilePoolStats,
} from "./core/index.ts"
export {
  supportsVectorTiles,
  VectorTileError,
  VectorTilePool,
} from "./core/index.ts"
export type { VectorTileImageryProviderOptions } from "./imagery-provider.ts"
export { VectorTileImageryProvider } from "./imagery-provider.ts"
export type { LabelOptions } from "./options.ts"
export {
  DEFAULT_LABEL_OPTIONS,
  MAPLIBRE_SCREEN_SPACE_ERROR,
} from "./options.ts"
export type { StyleOptions, VectorTileStats } from "./style-runtime.ts"
export type { LabelSource } from "./vector-tile-labels.ts"
export { VectorTileLabels } from "./vector-tile-labels.ts"
export type {
  VectorTileLayerHost,
  VectorTileLayerOptions,
} from "./vector-tile-layer.ts"
export { VectorTileLayer } from "./vector-tile-layer.ts"
