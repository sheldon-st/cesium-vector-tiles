/** Laying a label's glyphs along a line on screen (road and river names). */

export interface ScreenPoint {
  x: number
  y: number
}

/** One glyph's place: its centre on screen and where that is on the line. */
export interface PlacedGlyph {
  x: number
  y: number
  /** Direction of the text, radians, screen axes (y down). */
  angle: number
  /** Segment of the original line (vertex i → i + 1) and position along it. */
  segment: number
  t: number
}

function wrapAngle(a: number): number {
  let angle = a
  while (angle > Math.PI) angle -= 2 * Math.PI
  while (angle < -Math.PI) angle += 2 * Math.PI
  return angle
}

/**
 * Centres glyphs of the given advances on `points` (screen pixels), the way
 * MapLibre places line labels: the text reads left to right (the line is
 * walked backwards when it runs right to left), and a bend sharper than
 * `maxAngle` between neighbouring glyphs rejects the placement, as does a line
 * shorter than the text. Returns null when the text can't be placed.
 */
export function placeAlongLine(
  points: readonly ScreenPoint[],
  advances: readonly number[],
  maxAngle: number,
): PlacedGlyph[] | null {
  const n = points.length
  if (n < 2) return null
  const width = advances.reduce((sum, a) => sum + a, 0)
  const lengths = [0]
  for (let i = 1; i < n; i++)
    lengths.push(
      lengths[i - 1] +
        Math.hypot(
          points[i].x - points[i - 1].x,
          points[i].y - points[i - 1].y,
        ),
    )
  const total = lengths[n - 1]
  if (width > total) return null
  // Read left to right: walk the line backwards when it runs right to left.
  const reversed = points[n - 1].x < points[0].x
  const at = (d: number) => {
    const distance = reversed ? total - d : d
    let i = 0
    while (i < n - 2 && lengths[i + 1] < distance) i++
    const a = points[i]
    const b = points[i + 1]
    const length = lengths[i + 1] - lengths[i] || 1
    const t = Math.min(1, Math.max(0, (distance - lengths[i]) / length))
    let angle = Math.atan2(b.y - a.y, b.x - a.x)
    if (reversed) angle = wrapAngle(angle + Math.PI)
    return {
      x: a.x + (b.x - a.x) * t,
      y: a.y + (b.y - a.y) * t,
      angle,
      segment: i,
      t,
    }
  }
  const glyphs: PlacedGlyph[] = []
  let d = (total - width) / 2
  for (const advance of advances) {
    const glyph = at(d + advance / 2)
    const previous = glyphs[glyphs.length - 1]
    if (
      previous &&
      Math.abs(wrapAngle(glyph.angle - previous.angle)) > maxAngle
    )
      return null
    glyphs.push(glyph)
    d += advance
  }
  return glyphs
}
