/**
 * Label candidates from a tile's symbol layers. Placement (collision, which
 * labels show) happens on the main thread in screen space; this side resolves
 * each label's text, font, colours, anchor and measured size, so the main
 * thread does no style evaluation or text measuring.
 */

import { lineAnchors } from "./line-labels.ts"
import {
  type DecodedTile,
  FlatGeometry,
  GeometryType,
  readFeature,
} from "./mvt.ts"
import { cssColor } from "./render.ts"
import type { CompiledSymbolLayer, StyleFeature } from "./style.ts"
import type { TileId } from "./tile-math.ts"

export type TextAnchor =
  | "center"
  | "left"
  | "right"
  | "top"
  | "bottom"
  | "top-left"
  | "top-right"
  | "bottom-left"
  | "bottom-right"

export interface LabelCandidate {
  /** Stable across passes: layer, text and position. */
  key: string
  /** Style layer index; higher layers are placed first, as in MapLibre. */
  layer: number
  sortKey: number
  /** Feature order within the tile (ties). */
  order: number
  lon: number
  lat: number
  /** Lines joined with "\n". */
  text: string
  /** CSS font shorthand. */
  font: string
  /** Font size in CSS pixels. */
  size: number
  color: string
  haloColor: string | null
  haloWidth: number
  anchor: TextAnchor
  /** `text-offset` in CSS pixels (y down). */
  offsetX: number
  offsetY: number
  /** Measured text box in CSS pixels. */
  width: number
  height: number
  padding: number
  allowOverlap: boolean
  ignorePlacement: boolean
  /** For line-placed labels: the text follows this line. */
  line?: LineText
}

/** A line-placed label's glyphs and the stretch of line they follow. */
export interface LineText {
  /** lon, lat, lon, lat, … centred on the anchor by length. */
  path: number[]
  /** One entry per character (grapheme). */
  chars: string[]
  /** Each character's advance in CSS pixels, letter spacing included. */
  advances: number[]
  /** Largest bend between neighbouring glyphs, radians (`text-max-angle`). */
  maxAngle: number
  /**
   * `symbol-spacing` in CSS pixels: the same text isn't shown again closer
   * than this, whichever feature or tile it comes from.
   */
  spacing: number
}

/** Width of `text` in CSS pixels when drawn in `font`. */
export type MeasureText = (font: string, text: string) => number

const WEIGHTS: Record<string, number> = {
  thin: 100,
  hairline: 100,
  extralight: 200,
  ultralight: 200,
  light: 300,
  regular: 400,
  book: 400,
  medium: 500,
  semibold: 600,
  demibold: 600,
  bold: 700,
  extrabold: 800,
  black: 900,
  heavy: 900,
}

/**
 * CSS font for a MapLibre font stack such as ["Montserrat SemiBold Italic",
 * "Open Sans Bold"]: weight and style from the first name, its family first,
 * then the stack's other families, then the system UI font.
 *
 * @internal Exported for tests.
 */
export function cssFont(stack: readonly string[], size: number): string {
  let weight = 400
  let italic = false
  const families: string[] = []
  stack.forEach((name, index) => {
    const words = name.split(/\s+/)
    const kept: string[] = []
    for (const word of words) {
      const lower = word.toLowerCase()
      if (lower === "italic" || lower === "oblique") {
        if (index === 0) italic = true
      } else if (lower in WEIGHTS) {
        if (index === 0) weight = WEIGHTS[lower]
      } else kept.push(word)
    }
    const family = kept.join(" ")
    if (family && !families.includes(family)) families.push(family)
  })
  const list = [...families.map((f) => `"${f}"`), "system-ui", "sans-serif"]
  return `${italic ? "italic " : ""}${weight} ${Math.round(size * 10) / 10}px ${list.join(", ")}`
}

function textOf(value: unknown): string {
  if (typeof value === "string") return value
  if (value && typeof value === "object" && "sections" in value) {
    const sections = (value as { sections: { text: string }[] }).sections
    return sections.map((section) => section.text).join("")
  }
  return value == null ? "" : String(value)
}

/** Greedy word wrap to `maxWidth` CSS pixels. */
function wrap(
  text: string,
  font: string,
  maxWidth: number,
  measure: MeasureText,
): string[] {
  const words = text.split(" ")
  if (words.length < 2 || measure(font, text) <= maxWidth) return [text]
  const lines: string[] = []
  let line = ""
  for (const word of words) {
    const next = line ? `${line} ${word}` : word
    if (line && measure(font, next) > maxWidth) {
      lines.push(line)
      line = word
    } else line = next
  }
  if (line) lines.push(line)
  return lines
}

function toLonLat(
  tile: TileId,
  extent: number,
  x: number,
  y: number,
): [number, number] {
  const n = 2 ** tile.z
  const mx = (tile.x + x / extent) / n
  const my = (tile.y + y / extent) / n
  const lon = mx * 360 - 180
  const lat = (Math.atan(Math.sinh(Math.PI * (1 - 2 * my))) * 180) / Math.PI
  return [lon, lat]
}

const geometry = new FlatGeometry()

/** Anchor points (tile units) for a point-placed label on this feature. */
function anchorsOf(type: number): [number, number][] {
  const { coords, ends, parts } = geometry
  if (type === GeometryType.point) {
    const out: [number, number][] = []
    for (let p = 0; p < parts; p++) {
      const start = p === 0 ? 0 : ends[p - 1]
      out.push([coords[start], coords[start + 1]])
    }
    return out
  }
  if (type === GeometryType.polygon)
    return [
      [
        (geometry.minX + geometry.maxX) / 2,
        (geometry.minY + geometry.maxY) / 2,
      ],
    ]
  // A point-placed label on a line sits on its middle vertex.
  const middle = Math.floor(ends[0] / 4) * 2
  return [[coords[middle], coords[middle + 1]]]
}

function numberPair(value: unknown): [number, number] {
  const list = Array.isArray(value)
    ? value
    : value && typeof value === "object" && "values" in value
      ? (value as { values: unknown[] }).values
      : []
  return [Number(list[0]) || 0, Number(list[1]) || 0]
}

/** A label's look, resolved for one feature (everything but its position). */
type LabelLook = Omit<LabelCandidate, "key" | "order" | "lon" | "lat">

/** Replaces "{name}" tokens with feature properties, as MapLibre does. */
function resolveTokens(
  text: string,
  properties: StyleFeature["properties"],
): string {
  return text.replace(/{([^{}]+)}/g, (_, key: string) =>
    String(properties[key] ?? ""),
  )
}

function transformText(text: string, transform: unknown): string {
  if (transform === "uppercase") return text.toUpperCase()
  if (transform === "lowercase") return text.toLowerCase()
  return text
}

/** Resolves `feature`'s label in `layer` at `zoom`, or null when it has none. */
function resolveLook(
  layer: CompiledSymbolLayer,
  feature: StyleFeature,
  zoom: number,
  measure: MeasureText,
): LabelLook | null {
  const get = (key: string) =>
    (layer.layout[key] ?? layer.paint[key])?.value(zoom, feature)
  const field = textOf(get("text-field"))
  const text = transformText(
    // A constant text-field may use legacy "{property}" tokens.
    (layer.layout["text-field"]?.featureFree
      ? resolveTokens(field, feature.properties)
      : field
    ).trim(),
    get("text-transform"),
  )
  const size = Number(get("text-size")) || 16
  const opacity = Number(get("text-opacity") ?? 1)
  const color = cssColor(get("text-color"), opacity)
  if (!text || !color) return null
  const stack = get("text-font")
  const font = cssFont(
    Array.isArray(stack) ? (stack as string[]) : ["Open Sans Regular"],
    size,
  )
  // Line-placed labels follow their line on one row; only point labels wrap.
  const maxWidth =
    layer.placement === "point"
      ? (Number(get("text-max-width")) || 10) * size
      : Number.POSITIVE_INFINITY
  const lines = wrap(text, font, maxWidth, measure)
  const lineHeight = (Number(get("text-line-height")) || 1.2) * size
  const [ox, oy] = numberPair(get("text-offset"))
  const haloWidth = Number(get("text-halo-width")) || 0
  return {
    layer: layer.index,
    sortKey: Number(get("symbol-sort-key")) || 0,
    text: lines.join("\n"),
    font,
    size,
    color,
    haloColor: haloWidth > 0 ? cssColor(get("text-halo-color"), opacity) : null,
    haloWidth,
    anchor: (get("text-anchor") as TextAnchor) ?? "center",
    offsetX: ox * size,
    offsetY: oy * size,
    width: Math.max(...lines.map((line) => measure(font, line))),
    height: lineHeight * lines.length,
    padding: Number(get("text-padding")) || 0,
    allowOverlap: get("text-allow-overlap") === true,
    ignorePlacement: get("text-ignore-placement") === true,
  }
}

interface Placement {
  x: number
  y: number
  line?: LineText
}

/**
 * Anchors with their line text for a line-placed label: along each line part
 * (or a polygon's outer ring), every `symbol-spacing` CSS pixels at `zoom`.
 */
function linePlacements(
  layer: CompiledSymbolLayer,
  look: LabelLook,
  feature: StyleFeature,
  tile: { id: TileId; extent: number },
  zoom: number,
  measure: MeasureText,
): Placement[] {
  if (feature.type === GeometryType.point) return []
  const get = (key: string) => layer.layout[key]?.value(zoom, feature)
  const letterSpacing = (Number(get("text-letter-spacing")) || 0) * look.size
  const chars = Array.from(look.text)
  const advances = chars.map((ch) => measure(look.font, ch) + letterSpacing)
  const width = advances.reduce((sum, a) => sum + a, 0)
  // CSS pixels per tile unit at the camera's zoom (512 px tiles).
  const pixels = (512 * 2 ** (zoom - tile.id.z)) / tile.extent
  const maxAngle = ((Number(get("text-max-angle")) || 45) * Math.PI) / 180
  const spacing = Number(get("symbol-spacing")) || 250
  const parts = feature.type === GeometryType.polygon ? 1 : geometry.parts
  const out: Placement[] = []
  for (let part = 0; part < parts; part++) {
    const anchors = lineAnchors(
      geometry.coords,
      part === 0 ? 0 : geometry.ends[part - 1],
      geometry.ends[part],
      {
        spacing: spacing / pixels,
        halfLength: (width / 2 + look.size) / pixels,
        center: layer.placement === "line-center",
      },
    )
    for (const anchor of anchors) {
      const path: number[] = []
      for (let i = 0; i < anchor.path.length; i += 2)
        path.push(
          ...toLonLat(tile.id, tile.extent, anchor.path[i], anchor.path[i + 1]),
        )
      out.push({
        x: anchor.x,
        y: anchor.y,
        line: { path, chars, advances, maxAngle, spacing },
      })
    }
  }
  return out
}

function candidatesFor(
  layer: CompiledSymbolLayer,
  tile: DecodedTile,
  tileId: TileId,
  zoom: number,
  measure: MeasureText,
  out: LabelCandidate[],
): void {
  const source = tile.layers.get(layer.sourceLayer)
  if (!source) return
  const count = source.features.length / 2
  for (let i = 0; i < count; i++) {
    const raw = readFeature(tile, source, i)
    const feature: StyleFeature = {
      type: raw.type,
      id: raw.id,
      properties: raw.properties,
    }
    // MapLibre evaluates filters at the tile's zoom and sizes at the camera's.
    if (!layer.filter(tileId.z, feature)) continue
    const look = resolveLook(layer, feature, zoom, measure)
    if (!look) continue
    geometry.read(tile, raw)
    const placements: Placement[] =
      layer.placement === "point"
        ? anchorsOf(raw.type).map(([x, y]) => ({ x, y }))
        : linePlacements(
            layer,
            look,
            feature,
            { id: tileId, extent: source.extent },
            zoom,
            measure,
          )
    for (const { x, y, line } of placements) {
      // Buffer copies of a neighbour's label sit outside this tile; skip them.
      if (x < 0 || y < 0 || x >= source.extent || y >= source.extent) continue
      const [lon, lat] = toLonLat(tileId, source.extent, x, y)
      out.push({
        ...look,
        key: `${layer.index}|${look.text}|${lon.toFixed(5)}|${lat.toFixed(5)}`,
        order: i,
        lon,
        lat,
        line,
      })
    }
  }
}

/**
 * Label candidates for `tile` at camera `zoom` (MapLibre zoom, fractional):
 * point labels, and line labels (road and river names) with their line.
 */
export function extractLabels(
  symbols: readonly CompiledSymbolLayer[],
  tile: DecodedTile,
  tileId: TileId,
  zoom: number,
  measure: MeasureText,
): LabelCandidate[] {
  const out: LabelCandidate[] = []
  for (const layer of symbols) {
    if (zoom < layer.minZoom || zoom >= layer.maxZoom) continue
    candidatesFor(layer, tile, tileId, zoom, measure, out)
  }
  return out
}
