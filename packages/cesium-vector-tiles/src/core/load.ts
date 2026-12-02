import type { VectorStyle } from "./types.ts"

/** The single vector source a basemap style draws from. */
export interface VectorSource {
  /** Tile URL templates with `{z}`, `{x}`, `{y}`. */
  tiles: string[]
  minZoom: number
  maxZoom: number
  /** HTML attribution from the style or TileJSON. */
  attribution?: string
}

export interface LoadedVectorStyle {
  style: VectorStyle
  source: VectorSource
}

export interface LoadVectorStyleOptions {
  /** Rewrites every URL the style or TileJSON names (e.g. to add an API key). */
  transformUrl?: (url: string) => string
  signal?: AbortSignal
}

function absolute(url: string, base: string): string {
  const resolved = new URL(url, base)
  if (resolved.protocol !== "https:" && resolved.protocol !== "http:")
    throw new Error(`Unsupported vector style URL: ${url}`)
  // URL() escapes template braces; tile templates need them literal.
  return resolved.href.replace(/%7B/gi, "{").replace(/%7D/gi, "}")
}

async function readJson(
  url: string,
  signal: AbortSignal | undefined,
): Promise<{ json: Record<string, unknown>; url: string }> {
  const response = await fetch(url, { signal, credentials: "omit" })
  if (!response.ok)
    throw new Error(`Vector style request failed (HTTP ${response.status})`)
  return { json: await response.json(), url: response.url || url }
}

type VectorSourceSpec = Extract<
  VectorStyle["sources"][string],
  { type: "vector" }
>

function onlyVectorSource(style: VectorStyle): VectorSourceSpec {
  const sources = Object.values(style.sources ?? {}).filter(
    (source): source is VectorSourceSpec => source.type === "vector",
  )
  if (sources.length !== 1)
    throw new Error(
      `Expected one vector source in the style, found ${sources.length}`,
    )
  return sources[0]
}

/** The source's tile templates and zoom range, from the style or its TileJSON. */
async function resolveSource(
  spec: VectorSourceSpec,
  base: string,
  transform: (url: string) => string,
  signal: AbortSignal | undefined,
): Promise<VectorSource> {
  let fields: Record<string, unknown> = { ...spec }
  let tilesBase = base
  if (!spec.tiles?.length && spec.url) {
    const tileJson = await readJson(transform(absolute(spec.url, base)), signal)
    // The style's own zoom range and attribution win over the TileJSON's.
    fields = { ...tileJson.json, ...fields, tiles: tileJson.json.tiles }
    tilesBase = tileJson.url
  }
  const tiles = fields.tiles as string[] | undefined
  if (!tiles?.length) throw new Error("The vector source lists no tiles")
  return {
    tiles: tiles.map((tile) => transform(absolute(tile, tilesBase))),
    minZoom: (fields.minzoom as number | undefined) ?? 0,
    maxZoom: (fields.maxzoom as number | undefined) ?? 14,
    attribution: fields.attribution as string | undefined,
  }
}

/**
 * Loads a MapLibre style with exactly one vector source, resolving relative
 * URLs and a TileJSON `url` into tile templates.
 */
export async function loadVectorStyle(
  styleUrl: string,
  options: LoadVectorStyleOptions = {},
): Promise<LoadedVectorStyle> {
  const transform = options.transformUrl ?? ((url: string) => url)
  const { json, url: base } = await readJson(
    transform(styleUrl),
    options.signal,
  )
  const style = json as unknown as VectorStyle
  if (style.version !== 8 || !Array.isArray(style.layers))
    throw new Error("Not a MapLibre style (version 8)")
  const source = await resolveSource(
    onlyVectorSource(style),
    base,
    transform,
    options.signal,
  )
  return { style, source }
}
