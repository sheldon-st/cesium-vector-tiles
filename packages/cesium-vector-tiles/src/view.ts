import type { Scene } from "cesium"

/**
 * West, south, east, north in degrees. Longitudes are in [-180, 180], so east
 * is less than west when the view crosses the antimeridian.
 */
export type LonLatBounds = [number, number, number, number]

/**
 * What labels need to know about the map view: `sceneView` derives it from a
 * Cesium scene. Kept as a seam so camera maths (tile cover, heights) can
 * change in one place.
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
  /**
   * Where label tiles centre, nearest first: the ground near the camera in a
   * tilted view; undefined for the centre of `bounds()`.
   */
  focus(): { lon: number; lat: number } | undefined
  /** Calls back on every camera change; returns an unsubscribe function. */
  onChange(callback: () => void): () => void
  /** Calls back when the camera stops; returns an unsubscribe function. */
  onMoveEnd(callback: () => void): () => void
}
