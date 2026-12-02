/**
 * Tuning for vector basemaps. Kept apart from the vector code, which loads
 * lazily, so the host can pass options without pulling it into startup.
 */

/** How basemap labels follow the camera. All of it can change live. */
export interface BasemapLabelOptions {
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

/** Painted tile size: by the screen's pixel ratio, or fixed. */
export type VectorTileSharpness = "auto" | "standard" | "high"

export interface VectorBasemapOptions {
  /**
   * Globe `maximumScreenSpaceError` (CSS px) while a vector basemap shows.
   * √½ picks the tile level MapLibre would; larger loads coarser tiles.
   */
  detail: number
  sharpness: VectorTileSharpness
  labels: BasemapLabelOptions
}

export const DEFAULT_VECTOR_OPTIONS: VectorBasemapOptions = {
  detail: Math.SQRT1_2,
  sharpness: "auto",
  labels: {
    updateWhileMoving: true,
    updateInterval: 250,
    placementInterval: 120,
    preloadMargin: 0.5,
    maxLabels: 600,
    lineLabels: true,
  },
}
