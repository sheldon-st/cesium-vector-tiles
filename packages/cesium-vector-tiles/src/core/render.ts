/**
 * Paints a tile's background, fill and line layers onto a 2D canvas.
 *
 * Features that share a resolved style within a layer are batched into one
 * `Path2D`, so a layer of thousands of roads is a handful of strokes. Labels
 * and icons are not painted here; they are placed in screen space.
 */
import {
  type DecodedTile,
  FlatGeometry,
  GeometryType,
  readFeature,
} from "./mvt.ts"
import type { CompiledLayer, CompiledStyle, StyleFeature } from "./style.ts"
import type { SourceWindow } from "./tile-math.ts"

/** Style pixels per tile: MapLibre styles are written for 512 px tiles. */
const STYLE_TILE_SIZE = 512

interface StyleColor {
  r: number
  g: number
  b: number
  a: number
}

function isColor(value: unknown): value is StyleColor {
  return typeof value === "object" && value !== null && "r" in value
}

/** CSS colour for a style-spec Color (premultiplied) times `opacity`. */
export function cssColor(value: unknown, opacity = 1): string | null {
  if (!isColor(value) || value.a <= 0 || opacity <= 0) return null
  const { r, g, b, a } = value
  const channel = (c: number) => Math.round(Math.min(1, c / a) * 255)
  return `rgba(${channel(r)},${channel(g)},${channel(b)},${a * Math.min(1, opacity)})`
}

function numberArray(value: unknown): number[] {
  if (Array.isArray(value)) return value.filter((v) => typeof v === "number")
  // style-spec wraps some arrays (e.g. NumberArray) in { values }.
  if (value && typeof value === "object" && "values" in value) {
    const values = (value as { values: unknown }).values
    if (Array.isArray(values)) return values
  }
  return []
}

export interface PaintTarget {
  /** Canvas size in device pixels (square). */
  size: number
  /** Style zoom the tile is painted at. */
  zoom: number
  window: SourceWindow
}

export interface PaintResult {
  features: number
}

interface Batch {
  path: Path2D
  fill?: string
  stroke?: string
  width: number
  dash: number[]
  cap: CanvasLineCap
  join: CanvasLineJoin
  translateX: number
  translateY: number
}

const geometry = new FlatGeometry()

/** Resolves a layer's feature-free values once per tile. */
function resolver(layer: CompiledLayer, zoom: number) {
  const cache = new Map<string, unknown>()
  for (const [key, property] of Object.entries(layer.paint))
    if (property.featureFree) cache.set(key, property.value(zoom))
  for (const [key, property] of Object.entries(layer.layout))
    if (property.featureFree) cache.set(key, property.value(zoom))
  return (key: string, feature: StyleFeature): unknown => {
    if (cache.has(key)) return cache.get(key)
    const property = layer.paint[key] ?? layer.layout[key]
    return property?.value(zoom, feature)
  }
}

type Getter = (key: string, feature: StyleFeature) => unknown
type BatchStyle = Omit<Batch, "path">

function fillStyle(
  layer: CompiledLayer,
  get: Getter,
  feature: StyleFeature,
  pixelRatio: number,
): BatchStyle | null {
  const opacity = Number(get("fill-opacity", feature))
  const fill = cssColor(get("fill-color", feature), opacity)
  const stroke = layer.outline
    ? cssColor(get("fill-outline-color", feature), opacity)
    : null
  if (!fill && !stroke) return null
  const [tx = 0, ty = 0] = numberArray(get("fill-translate", feature))
  return {
    fill: fill ?? undefined,
    stroke: stroke ?? undefined,
    width: pixelRatio,
    dash: [],
    cap: "butt",
    join: "miter",
    translateX: tx * pixelRatio,
    translateY: ty * pixelRatio,
  }
}

function lineStyle(
  get: Getter,
  feature: StyleFeature,
  pixelRatio: number,
): BatchStyle | null {
  const stroke = cssColor(
    get("line-color", feature),
    Number(get("line-opacity", feature)),
  )
  const width = Number(get("line-width", feature)) * pixelRatio
  if (!stroke || !(width > 0)) return null
  return {
    stroke,
    width,
    // Dash lengths are in line widths.
    dash: numberArray(get("line-dasharray", feature)).map((d) => d * width),
    cap: (get("line-cap", feature) as CanvasLineCap) ?? "butt",
    join: (get("line-join", feature) as CanvasLineJoin) ?? "miter",
    translateX: 0,
    translateY: 0,
  }
}

function batchKey(style: BatchStyle): string {
  return `${style.fill}|${style.stroke}|${style.width}|${style.dash.join(",")}|${style.cap}|${style.join}|${style.translateX},${style.translateY}`
}

function drawBatches(
  ctx: OffscreenCanvasRenderingContext2D,
  batches: Iterable<Batch>,
) {
  for (const batch of batches) {
    ctx.save()
    if (batch.translateX || batch.translateY)
      ctx.translate(batch.translateX, batch.translateY)
    if (batch.fill) {
      ctx.fillStyle = batch.fill
      ctx.fill(batch.path)
    }
    if (batch.stroke) {
      ctx.strokeStyle = batch.stroke
      ctx.lineWidth = batch.width
      ctx.lineCap = batch.cap
      ctx.lineJoin = batch.join
      ctx.miterLimit = 2
      ctx.setLineDash(batch.dash)
      ctx.stroke(batch.path)
    }
    ctx.restore()
  }
}

/** Tile units → canvas pixels for one source layer. */
interface Projection {
  scale: number
  offsetX: number
  offsetY: number
  size: number
  /** Features further outside the canvas than this cannot reach it. */
  margin: number
}

function offCanvas(p: Projection): boolean {
  return (
    geometry.maxX * p.scale + p.offsetX < -p.margin ||
    geometry.minX * p.scale + p.offsetX > p.size + p.margin ||
    geometry.maxY * p.scale + p.offsetY < -p.margin ||
    geometry.minY * p.scale + p.offsetY > p.size + p.margin
  )
}

/** Appends the current geometry to `path`, closing rings for polygons. */
function trace(path: Path2D, p: Projection, close: boolean): void {
  const { coords, ends } = geometry
  let start = 0
  for (let part = 0; part < geometry.parts; part++) {
    const end = ends[part]
    path.moveTo(
      coords[start] * p.scale + p.offsetX,
      coords[start + 1] * p.scale + p.offsetY,
    )
    for (let i = start + 2; i < end; i += 2)
      path.lineTo(
        coords[i] * p.scale + p.offsetX,
        coords[i + 1] * p.scale + p.offsetY,
      )
    if (close) path.closePath()
    start = end
  }
}

function paintLayer(
  ctx: OffscreenCanvasRenderingContext2D,
  layer: CompiledLayer,
  tile: DecodedTile,
  target: PaintTarget,
): number {
  const source = layer.sourceLayer ? tile.layers.get(layer.sourceLayer) : null
  if (!source) return 0
  const { size, zoom, window } = target
  const pixelRatio = size / STYLE_TILE_SIZE
  const projection: Projection = {
    scale: (size * window.scale) / source.extent,
    offsetX: -window.offsetX * size,
    offsetY: -window.offsetY * size,
    size,
    margin: 64 * pixelRatio,
  }
  const get = resolver(layer, zoom)
  const batches = new Map<string, Batch>()
  const fill = layer.type === "fill"
  const count = source.features.length / 2
  let painted = 0
  for (let i = 0; i < count; i++) {
    const raw = readFeature(tile, source, i)
    const polygon = raw.type === GeometryType.polygon
    // Fills take polygons; lines take lines and polygon outlines.
    if (fill ? !polygon : raw.type === GeometryType.point) continue
    const feature: StyleFeature = {
      type: raw.type,
      id: raw.id,
      properties: raw.properties,
    }
    if (!layer.filter(zoom, feature)) continue
    geometry.read(tile, raw)
    if (offCanvas(projection)) continue
    const style = fill
      ? fillStyle(layer, get, feature, pixelRatio)
      : lineStyle(get, feature, pixelRatio)
    if (!style) continue
    const key = batchKey(style)
    let batch = batches.get(key)
    if (!batch) {
      batch = { ...style, path: new Path2D() }
      batches.set(key, batch)
    }
    trace(batch.path, projection, polygon)
    painted++
  }
  drawBatches(ctx, batches.values())
  return painted
}

/**
 * Paints `tile` into `ctx`, which must already hold the transform from tile
 * pixels (y down) to the canvas. Returns how many features were drawn.
 */
export function paintTile(
  ctx: OffscreenCanvasRenderingContext2D,
  style: CompiledStyle,
  tile: DecodedTile,
  target: PaintTarget,
): PaintResult {
  let features = 0
  for (const layer of style.layers) {
    if (target.zoom < layer.minZoom || target.zoom >= layer.maxZoom) continue
    if (!layer.visible()) continue
    if (layer.type === "background") {
      const get = resolver(layer, target.zoom)
      const color = cssColor(
        get("background-color", { type: 0, properties: {} }),
        Number(get("background-opacity", { type: 0, properties: {} })),
      )
      if (color) {
        ctx.fillStyle = color
        ctx.fillRect(0, 0, target.size, target.size)
      }
      continue
    }
    features += paintLayer(ctx, layer, tile, target)
  }
  return { features }
}
