import type { Scene } from "cesium"

/**
 * West, south, east, north in degrees. Longitudes are in [-180, 180], so east
 * is less than west when the view crosses the antimeridian.
 */
export type LonLatBounds = [number, number, number, number]

/**
 * What basemap labels need to know about the map view. The host supplies it,
 * because zoom levels and view bounds across 2D, Columbus view and 3D are its
 * own camera maths; labels must agree with them.
 */
export interface BasemapView {
  readonly scene: Scene
  /**
   * Web Mercator zoom of the view, counted in 256 px tiles (so MapLibre's zoom
   * plus one), or undefined while the scene morphs or has no size.
   */
  zoom(): number | undefined
  /** The area on screen, or null when there is none. */
  bounds(): LonLatBounds | null
  /** Calls back on every camera change; returns an unsubscribe function. */
  onChange(callback: () => void): () => void
  /** Calls back when the camera stops; returns an unsubscribe function. */
  onMoveEnd(callback: () => void): () => void
}
