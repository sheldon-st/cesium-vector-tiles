/**
 * Label tuning, kept apart from the vector code (which a host should load
 * lazily) so startup code can hold options without pulling it in.
 */

/** How labels follow the camera. All of it can change live. */
export interface LabelOptions {
  /** Fetch and place labels while the camera moves, not only when it stops. */
  updateWhileMoving: boolean
  /** Least ms between label fetches while moving. */
  updateInterval: number
  /** Least ms between collision passes while moving. */
  placementInterval: number
  /** Extra area around the view to fetch labels for, as a fraction of it. */
  preloadMargin: number
  /** Most labels on screen. */
  maxLabels: number
  /** Show street and river names. */
  lineLabels: boolean
}

export const DEFAULT_LABEL_OPTIONS: Readonly<LabelOptions> = {
  updateWhileMoving: true,
  updateInterval: 250,
  placementInterval: 120,
  preloadMargin: 0.5,
  maxLabels: 600,
  lineLabels: true,
}

/**
 * Globe `maximumScreenSpaceError` (CSS px) at which Cesium picks the tile
 * level MapLibre would for 512 px style tiles. Cesium's default (2) draws
 * tiles up to 4× their design size, which blurs line work and labels.
 */
export const MAPLIBRE_SCREEN_SPACE_ERROR = Math.SQRT1_2
