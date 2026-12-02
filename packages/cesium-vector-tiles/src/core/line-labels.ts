/**
 * Anchors for line-placed labels (road and river names). Each anchor carries
 * the stretch of line its text needs, so the main thread can lay the glyphs
 * along it in screen space.
 */

/** One place on a line where a label could go, in tile units. */
export interface LineAnchor {
  x: number
  y: number
  /** The line around the anchor (x, y, x, y, …), centred on it by length. */
  path: number[]
}

export interface LineAnchorOptions {
  /** Distance between repeated labels, in tile units (`symbol-spacing`). */
  spacing: number
  /** Half the length the text needs, in tile units. */
  halfLength: number
  /** One label at the middle only (`line-center`). */
  center: boolean
  /** Most anchors per line part. */
  limit?: number
}

function pointAt(
  coords: ArrayLike<number>,
  start: number,
  lengths: number[],
  distance: number,
): [number, number, number] {
  let i = 0
  while (i < lengths.length - 2 && lengths[i + 1] < distance) i++
  const segment = lengths[i + 1] - lengths[i] || 1
  const t = Math.min(1, Math.max(0, (distance - lengths[i]) / segment))
  const at = start + i * 2
  return [
    coords[at] + (coords[at + 2] - coords[at]) * t,
    coords[at + 1] + (coords[at + 3] - coords[at + 1]) * t,
    i,
  ]
}

/** The part of the line between two distances along it. */
function slice(
  coords: ArrayLike<number>,
  start: number,
  lengths: number[],
  from: number,
  to: number,
): number[] {
  const [x0, y0, i0] = pointAt(coords, start, lengths, from)
  const [x1, y1, i1] = pointAt(coords, start, lengths, to)
  const path = [x0, y0]
  for (let i = i0 + 1; i <= i1; i++)
    path.push(coords[start + i * 2], coords[start + i * 2 + 1])
  path.push(x1, y1)
  return path
}

/**
 * Anchors along the line part `coords[start..end)` (x, y pairs). Like
 * MapLibre, repeats every `spacing`, starting half a spacing in, and keeps
 * only anchors with room for the text on both sides; a part too short for
 * any repeat but long enough for the text gets one label at its middle.
 */
export function lineAnchors(
  coords: ArrayLike<number>,
  start: number,
  end: number,
  options: LineAnchorOptions,
): LineAnchor[] {
  const lengths = [0]
  for (let i = start + 2; i < end; i += 2)
    lengths.push(
      lengths[lengths.length - 1] +
        Math.hypot(coords[i] - coords[i - 2], coords[i + 1] - coords[i - 1]),
    )
  const total = lengths[lengths.length - 1]
  const { halfLength, spacing } = options
  if (lengths.length < 2 || total < 2 * halfLength) return []
  const distances: number[] = []
  if (!options.center && spacing > 0)
    for (let d = spacing / 2; d < total; d += spacing)
      if (d >= halfLength && d + halfLength <= total) distances.push(d)
  if (!distances.length) distances.push(total / 2)
  return distances.slice(0, options.limit ?? 16).map((d) => {
    const [x, y] = pointAt(coords, start, lengths, d)
    return {
      x,
      y,
      path: slice(coords, start, lengths, d - halfLength, d + halfLength),
    }
  })
}
