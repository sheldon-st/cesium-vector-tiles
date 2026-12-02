import type {
  LayerSpecification,
  VectorStyle,
} from "@workspace/cesium-vector-tiles"

export type Layer = LayerSpecification

/** How cesium-vector-tiles draws a layer. */
export interface Drawn {
  as: "tiles" | "labels" | "skipped"
  /** Why a skipped layer isn't drawn. */
  reason?: string
}

/** The style's vector source: the one cesium-vector-tiles draws. */
export function vectorSourceOf(style: VectorStyle): string | undefined {
  return Object.entries(style.sources).find(
    ([, source]) => source.type === "vector",
  )?.[0]
}

/**
 * Mirrors the renderer's own rules (`compileStyle` in the package's
 * `core/style.ts`): background, fill and line layers are painted into tiles,
 * symbol layers with text become labels, the rest are skipped.
 */
export function drawnAs(layer: Layer, vectorSource: string | undefined): Drawn {
  if ("source" in layer && vectorSource && layer.source !== vectorSource)
    return { as: "skipped", reason: `source "${layer.source}"` }
  if (layer.type === "symbol")
    return layer.layout?.["text-field"] === undefined
      ? { as: "skipped", reason: "icons only (no sprites yet)" }
      : { as: "labels" }
  if (
    layer.type === "background" ||
    layer.type === "fill" ||
    layer.type === "line"
  ) {
    const paint = (layer.paint ?? {}) as Record<string, unknown>
    if ("background-pattern" in paint || "fill-pattern" in paint)
      return { as: "skipped", reason: "patterns" }
    return { as: "tiles" }
  }
  return { as: "skipped", reason: `${layer.type} layers` }
}

export function sourceLayerOf(layer: Layer): string | undefined {
  return "source-layer" in layer ? layer["source-layer"] : undefined
}

export function isVisible(layer: Layer): boolean {
  return layer.layout?.visibility !== "none"
}

interface Theme {
  key: string
  label: string
  /** OpenMapTiles source layers (used by CARTO, MapTiler, OpenFreeMap…). */
  sourceLayers?: string[]
  /** For other schemas: a match on the layer id. */
  pattern?: RegExp
}

/**
 * Map themes, listed top of the map first. A layer goes in the first theme
 * whose source layer it reads, else the first whose pattern matches its id.
 */
const THEMES: Theme[] = [
  { key: "labels", label: "Labels" },
  {
    key: "roads",
    label: "Roads & transport",
    sourceLayers: ["transportation", "aeroway"],
    pattern: /road|rail|tunnel|bridge|street|highway|motorway|path|aeroway/,
  },
  {
    key: "boundaries",
    label: "Boundaries",
    sourceLayers: ["boundary"],
    pattern: /border|boundar|admin/,
  },
  {
    key: "buildings",
    label: "Buildings",
    sourceLayers: ["building", "housenumber"],
    pattern: /building/,
  },
  {
    key: "water",
    label: "Water",
    sourceLayers: ["water", "waterway"],
    pattern: /water|river|stream|ferry|lake|ocean/,
  },
  {
    key: "land",
    label: "Land",
    sourceLayers: ["landcover", "landuse", "park", "mountain_peak"],
    pattern:
      /land|park|wood|forest|grass|sand|ice|glacier|hillshade|industrial|residential/,
  },
  { key: "background", label: "Background" },
  { key: "other", label: "Other" },
]

function themeOf(layer: Layer): Theme {
  const fallback = THEMES[THEMES.length - 1]
  if (layer.type === "symbol") return THEMES[0]
  if (layer.type === "background")
    return THEMES.find((t) => t.key === "background") ?? fallback
  const sourceLayer = sourceLayerOf(layer)
  return (
    THEMES.find((t) => sourceLayer && t.sourceLayers?.includes(sourceLayer)) ??
    THEMES.find((t) => t.pattern?.test(layer.id)) ??
    fallback
  )
}

export type GroupBy = "theme" | "source-layer" | "order"

export const GROUP_BY: Record<string, GroupBy> = {
  Theme: "theme",
  "Source layer": "source-layer",
  "Draw order": "order",
}

export interface LayerGroup {
  key: string
  label: string
  /** Top of the map first. */
  layers: Layer[]
}

/** The style's layers in groups, everything listed top of the map first. */
export function groupLayers(style: VectorStyle, by: GroupBy): LayerGroup[] {
  const topFirst = [...style.layers].reverse()
  if (by === "order")
    return [{ key: "all", label: "All layers", layers: topFirst }]
  const groups = new Map<string, LayerGroup>()
  const add = (key: string, label: string, layer: Layer) => {
    let group = groups.get(key)
    if (!group) {
      group = { key, label, layers: [] }
      groups.set(key, group)
    }
    group.layers.push(layer)
  }
  for (const layer of topFirst) {
    if (by === "theme") {
      const theme = themeOf(layer)
      add(theme.key, theme.label, layer)
    } else {
      const name = sourceLayerOf(layer) ?? `(${layer.type})`
      add(name, name, layer)
    }
  }
  const all = [...groups.values()]
  if (by === "theme")
    all.sort(
      (a, b) =>
        THEMES.findIndex((t) => t.key === a.key) -
        THEMES.findIndex((t) => t.key === b.key),
    )
  return all
}
