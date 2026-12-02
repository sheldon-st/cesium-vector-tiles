/** A tile in the XYZ (Web Mercator, y down from the north) scheme. */
export interface TileId {
  z: number
  x: number
  y: number
}

/**
 * Where a display tile reads its data. Past the source's maximum zoom a display
 * tile draws a sub-square of its ancestor ("overzoom"): `scale` is how many
 * display tiles span the source tile along one axis, and `offsetX`/`offsetY`
 * which of them this one is.
 */
export interface SourceWindow {
  source: TileId
  scale: number
  offsetX: number
  offsetY: number
}

export function sourceWindow(tile: TileId, maxZoom: number): SourceWindow {
  const z = Math.max(0, Math.min(tile.z, maxZoom))
  const depth = tile.z - z
  const scale = 2 ** depth
  const sx = Math.floor(tile.x / scale)
  const sy = Math.floor(tile.y / scale)
  return {
    source: { z, x: sx, y: sy },
    scale,
    offsetX: tile.x - sx * scale,
    offsetY: tile.y - sy * scale,
  }
}

export function tileKey(tile: TileId): string {
  return `${tile.z}/${tile.x}/${tile.y}`
}

/** Fills `{z}`, `{x}`, `{y}` in a tile URL template. */
export function tileUrl(template: string, tile: TileId): string {
  return template
    .replaceAll("{z}", String(tile.z))
    .replaceAll("{x}", String(tile.x))
    .replaceAll("{y}", String(tile.y))
}
