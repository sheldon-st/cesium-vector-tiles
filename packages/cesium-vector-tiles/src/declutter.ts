/** Screen-space helpers shared by the label layers. */

/** Cell size of the collision grid, px. */
const CELL = 8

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
    const c0 = Math.max(0, Math.floor(x / CELL))
    const c1 = Math.min(this.columns - 1, Math.floor((x + w) / CELL))
    const r0 = Math.max(0, Math.floor(y / CELL))
    const r1 = Math.min(this.rows - 1, Math.floor((y + h) / CELL))
    if (!options.allowOverlap && !this.free(c0, c1, r0, r1)) return false
    if (!options.ignorePlacement)
      for (let r = r0; r <= r1; r++)
        this.taken.fill(1, r * this.columns + c0, r * this.columns + c1 + 1)
    return true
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
 * Runs `pass` at most once per `interval` ms while it keeps being asked for
 * (leading and trailing), e.g. while the camera moves.
 */
export class ThrottledPass {
  private readonly pass: () => void
  private readonly interval: number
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
