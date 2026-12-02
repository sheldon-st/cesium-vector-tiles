/** Screen-space helpers shared by the label layers. */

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
