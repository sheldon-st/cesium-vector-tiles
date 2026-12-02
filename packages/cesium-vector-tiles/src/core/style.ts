/**
 * Compiles a MapLibre style once, so painting a tile or placing its labels only
 * evaluates what varies. Background, fill and line layers are painted into
 * tiles; symbol layers become screen-space label candidates. Filters and
 * property values go through MapLibre's own style-spec library, so
 * expressions, legacy functions and stops behave exactly as in MapLibre.
 * Worker-only: the style-spec library must stay out of the main bundle.
 */
import {
  expression,
  featureFilter,
  type LayerSpecification,
  latest,
  type StylePropertySpecification,
} from "@maplibre/maplibre-gl-style-spec"
import type { PropertyValue } from "./mvt.ts"
import type { VectorStyle } from "./types.ts"

/** A feature as style expressions see it. */
export interface StyleFeature {
  type: number
  id?: number
  properties: Record<string, PropertyValue>
}

/** One compiled paint or layout property. */
export interface StyleProperty {
  /** True when the value depends only on zoom, so a tile evaluates it once. */
  featureFree: boolean
  value(zoom: number, feature?: StyleFeature): unknown
}

export type PaintLayerType = "background" | "fill" | "line"

export interface CompiledLayer {
  id: string
  type: PaintLayerType
  sourceLayer?: string
  minZoom: number
  maxZoom: number
  filter(zoom: number, feature: StyleFeature): boolean
  paint: Record<string, StyleProperty>
  layout: Record<string, StyleProperty>
  /** `fill-outline-color` was set; MapLibre only draws an outline then. */
  outline: boolean
}

/** A symbol layer whose labels are placed in screen space. */
export interface CompiledSymbolLayer {
  id: string
  /** Position in the style; later layers are placed first, as in MapLibre. */
  index: number
  sourceLayer: string
  minZoom: number
  maxZoom: number
  /** "point" labels are placed; "line" (road and river names) not yet. */
  placement: string
  filter(zoom: number, feature: StyleFeature): boolean
  layout: Record<string, StyleProperty>
  paint: Record<string, StyleProperty>
}

export interface CompiledStyle {
  layers: CompiledLayer[]
  symbols: CompiledSymbolLayer[]
  /** Source layers the style reads; decoding skips the rest. */
  sourceLayers: Set<string>
  /** Layers this renderer skipped, with the reason. */
  skipped: { id: string; reason: string }[]
}

const PAINT: Record<PaintLayerType, readonly string[]> = {
  background: ["background-color", "background-opacity"],
  fill: ["fill-color", "fill-opacity", "fill-outline-color", "fill-translate"],
  line: [
    "line-color",
    "line-width",
    "line-opacity",
    "line-dasharray",
    "line-offset",
  ],
}

const LAYOUT: Record<PaintLayerType, readonly string[]> = {
  background: [],
  fill: [],
  line: ["line-cap", "line-join"],
}

const SYMBOL_LAYOUT = [
  "text-field",
  "text-font",
  "text-size",
  "text-transform",
  "text-offset",
  "text-anchor",
  "text-max-width",
  "text-line-height",
  "text-padding",
  "text-allow-overlap",
  "text-ignore-placement",
  "symbol-sort-key",
  "symbol-spacing",
  "text-letter-spacing",
  "text-max-angle",
  "text-keep-upright",
] as const

const SYMBOL_PAINT = [
  "text-color",
  "text-halo-color",
  "text-halo-width",
  "text-opacity",
] as const

type SpecGroups = Record<
  string,
  Record<string, StylePropertySpecification> | undefined
>

function compileProperty(
  layerType: string,
  group: "paint" | "layout",
  key: string,
  raw: unknown,
  rootKey: string,
): StyleProperty {
  const spec = (latest as unknown as SpecGroups)[`${group}_${layerType}`]?.[key]
  if (!spec) throw new Error(`Unknown style property ${key}`)
  const compiled = expression.normalizePropertyExpression(
    (raw ?? spec.default) as never,
    rootKey,
    spec,
  )
  return {
    featureFree: compiled.kind === "constant" || compiled.kind === "camera",
    value: (zoom, feature) =>
      compiled.evaluate({ zoom }, feature as never) as unknown,
  }
}

function compileGroup(
  layer: LayerSpecification,
  group: "paint" | "layout",
  keys: readonly string[],
  rootKey: string,
): Record<string, StyleProperty> {
  const spec = ((group === "paint" ? layer.paint : layer.layout) ??
    {}) as Record<string, unknown>
  const out: Record<string, StyleProperty> = {}
  for (const key of keys)
    out[key] = compileProperty(
      layer.type,
      group,
      key,
      spec[key],
      `${rootKey}.${group}.${key}`,
    )
  return out
}

function compileFilter(
  layer: LayerSpecification,
  rootKey: string,
): CompiledLayer["filter"] | null {
  const spec = "filter" in layer ? layer.filter : undefined
  const filter = featureFilter(spec, `${rootKey}.filter`)
  if (filter.needGeometry) return null
  return (zoom, feature) => filter.filter({ zoom }, feature as never) as boolean
}

function sourceLayerOf(layer: LayerSpecification): string | undefined {
  return "source-layer" in layer ? layer["source-layer"] : undefined
}

function isPaintLayer(
  layer: LayerSpecification,
): layer is LayerSpecification & { type: PaintLayerType } {
  return (
    layer.type === "background" ||
    layer.type === "fill" ||
    layer.type === "line"
  )
}

/** A compiled symbol layer, or why it is left out. */
function compileSymbol(
  layer: LayerSpecification & { type: "symbol" },
  index: number,
): CompiledSymbolLayer | { skip: string } {
  const sourceLayer = sourceLayerOf(layer)
  if (!sourceLayer || layer.layout?.["text-field"] === undefined)
    return { skip: "icon-only" }
  const rootKey = `layers[${index}]`
  const filter = compileFilter(layer, rootKey)
  if (!filter) return { skip: "geometry filters" }
  const placement = layer.layout?.["symbol-placement"]
  return {
    id: layer.id,
    index,
    sourceLayer,
    minZoom: layer.minzoom ?? 0,
    maxZoom: layer.maxzoom ?? 24,
    placement: typeof placement === "string" ? placement : "point",
    filter,
    layout: compileGroup(layer, "layout", SYMBOL_LAYOUT, rootKey),
    paint: compileGroup(layer, "paint", SYMBOL_PAINT, rootKey),
  }
}

function compilePaintLayer(
  layer: LayerSpecification & { type: PaintLayerType },
  index: number,
): CompiledLayer | { skip: string } {
  const rootKey = `layers[${index}]`
  const paintSpec = (layer.paint ?? {}) as Record<string, unknown>
  if ("background-pattern" in paintSpec || "fill-pattern" in paintSpec)
    return { skip: "patterns" }
  const filter = compileFilter(layer, rootKey)
  if (!filter) return { skip: "geometry filters" }
  return {
    id: layer.id,
    type: layer.type,
    sourceLayer: sourceLayerOf(layer),
    minZoom: layer.minzoom ?? 0,
    maxZoom: layer.maxzoom ?? 24,
    filter,
    paint: compileGroup(layer, "paint", PAINT[layer.type], rootKey),
    layout: compileGroup(layer, "layout", LAYOUT[layer.type], rootKey),
    outline: paintSpec["fill-outline-color"] !== undefined,
  }
}

export function compileStyle(style: VectorStyle): CompiledStyle {
  const result: CompiledStyle = {
    layers: [],
    symbols: [],
    sourceLayers: new Set(),
    skipped: [],
  }
  style.layers.forEach((layer, index) => {
    if (layer.layout?.visibility === "none") return
    if (layer.type === "symbol") {
      const symbol = compileSymbol(layer, index)
      // Icon-only layers (POI dots) are expected: no warning.
      if ("skip" in symbol) {
        if (symbol.skip !== "icon-only")
          result.skipped.push({ id: layer.id, reason: symbol.skip })
        return
      }
      result.symbols.push(symbol)
      result.sourceLayers.add(symbol.sourceLayer)
      return
    }
    if (!isPaintLayer(layer)) {
      result.skipped.push({ id: layer.id, reason: `${layer.type} layers` })
      return
    }
    const compiled = compilePaintLayer(layer, index)
    if ("skip" in compiled) {
      result.skipped.push({ id: layer.id, reason: compiled.skip })
      return
    }
    result.layers.push(compiled)
    if (compiled.sourceLayer) result.sourceLayers.add(compiled.sourceLayer)
  })
  return result
}
