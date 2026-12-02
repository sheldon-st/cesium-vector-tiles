/**
 * Vector tiles painted off the main thread, engine- and UI-free.
 *
 * The main-thread side loads a MapLibre style and runs a worker pool that
 * paints display tiles (background, fills, lines) into ImageBitmaps and
 * resolves label candidates; decoding and MapLibre's style-spec library live
 * only in the workers. A map engine wraps the pool in its own tile provider.
 */
export type { VectorTileErrorKind } from "./errors.ts"
export { VectorTileError } from "./errors.ts"
export type { FontChoice, FontFamilyResolver, FontTable } from "./fonts.ts"
export { fontTable, loadFontFaces } from "./fonts.ts"
export type { LabelCandidate, LineText, TextAnchor } from "./labels.ts"
export type {
  LoadedVectorStyle,
  LoadVectorStyleOptions,
  StyleFontFace,
  VectorSource,
} from "./load.ts"
export { loadVectorStyle } from "./load.ts"
export type {
  LabelJob,
  RenderedTile,
  RenderJob,
  SourceFetcher,
  TileJob,
  VectorTilePoolOptions,
  VectorTilePoolStats,
} from "./pool.ts"
export {
  sharedVectorTilePool,
  supportsVectorTiles,
  VectorTilePool,
} from "./pool.ts"
export type {
  RequestParameters,
  ResourceKind,
  TransformRequest,
} from "./request.ts"
export { resolveRequest } from "./request.ts"
export type { StateRefs } from "./style.ts"
export type { StyleChange } from "./style-change.ts"
export {
  initialState,
  NO_CHANGE,
  stateChange,
  styleChange,
} from "./style-change.ts"
export type { SourceWindow, TileId } from "./tile-math.ts"
export { sourceWindow, tileKey, tileUrl } from "./tile-math.ts"
export type { StyleReport, StyleSetup, VectorStyle } from "./types.ts"
