/**
 * Vector tile basemaps painted off the main thread.
 *
 * Engine- and UI-free. The main-thread entry loads a MapLibre style and runs a
 * worker pool that paints display tiles (background, fills, lines) into
 * ImageBitmaps; decoding and MapLibre's style-spec library live only in the
 * workers. A map engine wraps the pool in its own tile provider.
 */
export type { LabelCandidate, LineText, TextAnchor } from "./labels.ts"
export type {
  LoadedVectorStyle,
  LoadVectorStyleOptions,
  VectorSource,
} from "./load.ts"
export { loadVectorStyle } from "./load.ts"
export type {
  SourceFetcher,
  VectorTilePoolOptions,
  VectorTilePoolStats,
} from "./pool.ts"
export { supportsVectorTiles, VectorTilePool } from "./pool.ts"
export type { SourceWindow, TileId } from "./tile-math.ts"
export { sourceWindow, tileKey, tileUrl } from "./tile-math.ts"
export type { VectorStyle } from "./types.ts"
