/**
 * Compiles a MapLibre style once, so painting a tile or placing its labels only
 * evaluates what varies. Background, fill and line layers are painted into
 * tiles; symbol layers become screen-space label candidates. Filters and
 * property values go through MapLibre's own style-spec library, so
 * expressions, legacy functions and stops behave exactly as in MapLibre.
 * Worker-only: the style-spec library must stay out of the main bundle.
 */
import {
  createVisibilityExpression,
  expression,
  featureFilter,
  type LayerSpecification,
  latest,
  type StylePropertySpecification,
} from "@maplibre/maplibre-gl-style-spec"
import { cssFont, type FontTable } from "./fonts.ts"
import type { PropertyValue } from "./mvt.ts"
import { initialState } from "./style-change.ts"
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

/** Global state keys and which kind of layer reads them. */
export type StateRefs = Record<string, { tiles: boolean; labels: boolean }>

export type PaintLayerType = "background" | "fill" | "line"

export interface CompiledLayer {
  id: string
  type: PaintLayerType
  sourceLayer?: string
  minZoom: number
  maxZoom: number
  filter(zoom: number, feature: StyleFeature): boolean
  /** False while a `visibility` expression evaluates to "none". */
  visible(): boolean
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
  /** "point", or "line" for names along roads and rivers. */
  placement: string
  filter(zoom: number, feature: StyleFeature): boolean
  /** False while a `visibility` expression evaluates to "none". */
  visible(): boolean
  /** CSS font shorthand for a `text-font` stack at `size` CSS pixels. */
  font(stack: readonly string[], size: number): string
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
  /** Global state keys the style reads, by kind of layer. */
  stateRefs: StateRefs
}

export interface CompileOptions {
  /** The vector source's id; layers of other sources are skipped. */
  source?: string
  /**
   * Values for `global-state` expressions. Expressions keep a reference, so
   * changing a key in place changes what they evaluate to.
   */
  state?: Record<string, unknown>
  /** Font names mapped to CSS families. */
  fonts?: FontTable
}

/** Collects the global state keys each compiled expression reads. */
class Context {
  readonly state: Record<string, unknown>
  refs = new Set<string>()

  constructor(state: Record<string, unknown>) {
    this.state = state
  }

  track(refs: Iterable<string> | undefined): void {
    for (const key of refs ?? []) this.refs.add(key)
  }

  take(): Set<string> {
    const refs = this.refs
    this.refs = new Set()
    return refs
  }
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
  context: Context,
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
    context.state,
  )
  context.track(compiled.globalStateRefs)
  return {
    featureFree: compiled.kind === "constant" || compiled.kind === "camera",
    value: (zoom, feature) =>
      compiled.evaluate({ zoom }, feature as never) as unknown,
  }
}

function compileGroup(
  context: Context,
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
      context,
      layer.type,
      group,
      key,
      spec[key],
      `${rootKey}.${group}.${key}`,
    )
  return out
}

function compileFilter(
  context: Context,
  layer: LayerSpecification,
  rootKey: string,
): CompiledLayer["filter"] | null {
  const spec = "filter" in layer ? layer.filter : undefined
  const filter = featureFilter(spec, `${rootKey}.filter`, context.state)
  context.track(filter.getGlobalStateRefs())
  if (filter.needGeometry) return null
  return (zoom, feature) => filter.filter({ zoom }, feature as never) as boolean
}

const ALWAYS = () => true

/** Evaluates a `visibility` expression; literal "none" layers never compile. */
function compileVisibility(
  context: Context,
  layer: LayerSpecification,
  rootKey: string,
): () => boolean {
  const spec = layer.layout?.visibility
  if (spec === undefined || spec === "visible") return ALWAYS
  const visibility = createVisibilityExpression(
    spec,
    `${rootKey}.layout.visibility`,
    context.state,
  )
  context.track(visibility.getGlobalStateRefs())
  return () => visibility.evaluate() !== "none"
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
  context: Context,
  layer: LayerSpecification & { type: "symbol" },
  index: number,
  fonts: FontTable | undefined,
): CompiledSymbolLayer | { skip: string } {
  const sourceLayer = sourceLayerOf(layer)
  if (!sourceLayer || layer.layout?.["text-field"] === undefined)
    return { skip: "icon-only" }
  const rootKey = `layers[${index}]`
  const filter = compileFilter(context, layer, rootKey)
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
    visible: compileVisibility(context, layer, rootKey),
    font: (stack, size) => cssFont(stack, size, fonts),
    layout: compileGroup(context, layer, "layout", SYMBOL_LAYOUT, rootKey),
    paint: compileGroup(context, layer, "paint", SYMBOL_PAINT, rootKey),
  }
}

function compilePaintLayer(
  context: Context,
  layer: LayerSpecification & { type: PaintLayerType },
  index: number,
): CompiledLayer | { skip: string } {
  const rootKey = `layers[${index}]`
  const paintSpec = (layer.paint ?? {}) as Record<string, unknown>
  if ("background-pattern" in paintSpec || "fill-pattern" in paintSpec)
    return { skip: "patterns" }
  const filter = compileFilter(context, layer, rootKey)
  if (!filter) return { skip: "geometry filters" }
  return {
    id: layer.id,
    type: layer.type,
    sourceLayer: sourceLayerOf(layer),
    minZoom: layer.minzoom ?? 0,
    maxZoom: layer.maxzoom ?? 24,
    filter,
    visible: compileVisibility(context, layer, rootKey),
    paint: compileGroup(context, layer, "paint", PAINT[layer.type], rootKey),
    layout: compileGroup(context, layer, "layout", LAYOUT[layer.type], rootKey),
    outline: paintSpec["fill-outline-color"] !== undefined,
  }
}

/** Marks the state keys a layer read as read by `kind` layers. */
function addRefs(
  refs: StateRefs,
  keys: Set<string>,
  kind: "tiles" | "labels",
): void {
  for (const key of keys) {
    refs[key] ??= { tiles: false, labels: false }
    refs[key][kind] = true
  }
}

export function compileStyle(
  style: VectorStyle,
  options: CompileOptions = {},
): CompiledStyle {
  const context = new Context(options.state ?? initialState(style))
  const result: CompiledStyle = {
    layers: [],
    symbols: [],
    sourceLayers: new Set(),
    skipped: [],
    stateRefs: {},
  }
  style.layers.forEach((layer, index) => {
    if (layer.layout?.visibility === "none") return
    if (
      options.source !== undefined &&
      "source" in layer &&
      layer.source !== options.source
    ) {
      const type = style.sources[layer.source]?.type ?? "missing"
      result.skipped.push({
        id: layer.id,
        reason: `${type} source "${layer.source}"`,
      })
      return
    }
    context.take()
    if (layer.type === "symbol") {
      const symbol = compileSymbol(context, layer, index, options.fonts)
      // Icon-only layers (POI dots) are expected: no warning.
      if ("skip" in symbol) {
        if (symbol.skip !== "icon-only")
          result.skipped.push({ id: layer.id, reason: symbol.skip })
        return
      }
      result.symbols.push(symbol)
      result.sourceLayers.add(symbol.sourceLayer)
      addRefs(result.stateRefs, context.take(), "labels")
      return
    }
    if (!isPaintLayer(layer)) {
      result.skipped.push({ id: layer.id, reason: `${layer.type} layers` })
      return
    }
    const compiled = compilePaintLayer(context, layer, index)
    if ("skip" in compiled) {
      result.skipped.push({ id: layer.id, reason: compiled.skip })
      return
    }
    result.layers.push(compiled)
    if (compiled.sourceLayer) result.sourceLayers.add(compiled.sourceLayer)
    addRefs(result.stateRefs, context.take(), "tiles")
  })
  return result
}
