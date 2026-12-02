/**
 * Screen-space helpers for label layers: a collision grid, a guard against
 * repeating a name, a throttle for camera-driven passes and a horizon test.
 * A light entry of its own, so hosts can use them without loading the vector
 * basemap code.
 */
import { Cartesian3, type Ellipsoid } from "cesium"

/** Cell size of the collision grid, px. */
const CELL = 8

/** A screen box: x, y, width, height in CSS pixels. */
export type Box = [number, number, number, number]

/**
 * Coarse occupancy grid over the canvas: a label fits when none of the cells
 * its box touches is taken. Earlier boxes win.
 */
export class CollisionGrid {
  private readonly columns: number
  private readonly rows: number
  private readonly taken: Uint8Array

  constructor(width: number, height: number) {
    this.columns = Math.ceil(width / CELL) + 1
    this.rows = Math.ceil(height / CELL) + 1
    this.taken = new Uint8Array(this.columns * this.rows)
  }

  /**
   * Tries to place the box at (x, y) of size w×h. Returns false when it
   * collides (unless `allowOverlap`); claims its cells unless `ignorePlacement`.
   */
  place(
    x: number,
    y: number,
    w: number,
    h: number,
    options: { allowOverlap?: boolean; ignorePlacement?: boolean } = {},
  ): boolean {
    return this.placeAll([[x, y, w, h]], options)
  }

  /**
   * Places several boxes as one label (e.g. the glyphs of a road name): all
   * of them fit, or none is placed.
   */
  placeAll(
    boxes: readonly Box[],
    options: { allowOverlap?: boolean; ignorePlacement?: boolean } = {},
  ): boolean {
    const cells = boxes.map((box) => this.cells(box))
    if (!options.allowOverlap && !cells.every((c) => this.free(...c)))
      return false
    if (!options.ignorePlacement)
      for (const [c0, c1, r0, r1] of cells)
        for (let r = r0; r <= r1; r++)
          this.taken.fill(1, r * this.columns + c0, r * this.columns + c1 + 1)
    return true
  }

  private cells([x, y, w, h]: Box): [number, number, number, number] {
    return [
      Math.max(0, Math.floor(x / CELL)),
      Math.min(this.columns - 1, Math.floor((x + w) / CELL)),
      Math.max(0, Math.floor(y / CELL)),
      Math.min(this.rows - 1, Math.floor((y + h) / CELL)),
    ]
  }

  private free(c0: number, c1: number, r0: number, r1: number): boolean {
    for (let r = r0; r <= r1; r++) {
      const row = r * this.columns
      for (let c = c0; c <= c1; c++) if (this.taken[row + c]) return false
    }
    return true
  }
}

/**
 * Remembers where each text was placed on screen in a pass, so a name split
 * over several features (a river in pieces, a road across tiles) isn't shown
 * again too close to itself.
 */
export class RepeatGuard {
  private readonly placed = new Map<string, { x: number; y: number }[]>()

  /** True when `text` was already placed within `distance` px of (x, y). */
  near(text: string, x: number, y: number, distance: number): boolean {
    const limit = distance * distance
    return (this.placed.get(text) ?? []).some(
      (p) => (p.x - x) ** 2 + (p.y - y) ** 2 < limit,
    )
  }

  add(text: string, x: number, y: number): void {
    const list = this.placed.get(text)
    if (list) list.push({ x, y })
    else this.placed.set(text, [{ x, y }])
  }
}

/**
 * Runs `pass` at most once per `interval` ms while it keeps being asked for
 * (leading and trailing), e.g. while the camera moves.
 */
export class ThrottledPass {
  private readonly pass: () => void
  /** Minimum ms between runs; can change between runs. */
  interval: number
  private timer: ReturnType<typeof setTimeout> | null = null
  private last = 0

  constructor(pass: () => void, interval: number) {
    this.pass = pass
    this.interval = interval
  }

  schedule(): void {
    if (this.timer) return
    const wait = Math.max(0, this.interval - (performance.now() - this.last))
    this.timer = setTimeout(() => {
      this.timer = null
      this.run()
    }, wait)
  }

  /** Runs now (and counts as the latest run for throttling). */
  run(): void {
    this.last = performance.now()
    this.pass()
  }

  cancel(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
  }
}

/**
 * Horizon culling against the ellipsoid (scaled-space test): true when the
 * globe hides `point` from `camera`. Cesium's EllipsoidalOccluder does this
 * but isn't part of its public typings.
 */
export function makeHorizonTest(
  ellipsoid: Ellipsoid,
  camera: Cartesian3,
): (point: Cartesian3) => boolean {
  const radii = ellipsoid.radii
  const cv = new Cartesian3(
    camera.x / radii.x,
    camera.y / radii.y,
    camera.z / radii.z,
  )
  const vh = Cartesian3.magnitudeSquared(cv) - 1
  const vt = new Cartesian3()
  return (point) => {
    vt.x = point.x / radii.x - cv.x
    vt.y = point.y / radii.y - cv.y
    vt.z = point.z / radii.z - cv.z
    const vtDotVc = -Cartesian3.dot(vt, cv)
    return (
      vtDotVc > vh && (vtDotVc * vtDotVc) / Cartesian3.magnitudeSquared(vt) > vh
    )
  }
}
