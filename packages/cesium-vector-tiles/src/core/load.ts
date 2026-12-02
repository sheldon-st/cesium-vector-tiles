import { VectorTileError } from "./errors.ts"
import { fetchJson, resolveRequest, type TransformRequest } from "./request.ts"
import type { VectorStyle } from "./types.ts"

/**
 * The vector source a style draws from. One per style for now; the shape is
 * per source so styles with several can be supported later.
 */
export interface VectorSource {
  /** The source's id in the style. */
  id: string
  /** Absolute tile URL templates with `{z}`, `{x}`, `{y}`. */
  tiles: string[]
  minZoom: number
  maxZoom: number
  /** HTML attribution from the style or TileJSON. */
  attribution?: string
}

/** A font file the style names in `font-faces`. */
export interface StyleFontFace {
  /** The font name as `text-font` uses it, e.g. "Noto Sans Regular". */
  name: string
  /** Absolute URL of the font file. */
  url: string
  /** CSS `unicode-range`, when the file covers only part of Unicode. */
  unicodeRange?: string
}

export interface LoadedVectorStyle {
  style: VectorStyle
  source: VectorSource
  /** URL relative references in the style resolve against. */
  baseUrl: string | undefined
  fontFaces: StyleFontFace[]
}

export interface LoadVectorStyleOptions {
  /** Rewrites style, TileJSON and font requests (e.g. to add an API key). */
  transformRequest?: TransformRequest
  /** Base for relative URLs in a style object (a style URL is its own base). */
  baseUrl?: string
  signal?: AbortSignal
}

function absolute(url: string, base: string | undefined): string {
  let resolved: URL
  try {
    resolved = new URL(url, base ?? globalThis.location?.href)
  } catch {
    throw new VectorTileError(
      "style",
      `Can't resolve ${url}: pass baseUrl with a style object`,
    )
  }
  if (resolved.protocol !== "https:" && resolved.protocol !== "http:")
    throw new VectorTileError("unsupported", `Unsupported URL: ${url}`)
  // URL() escapes template braces; tile templates need them literal.
  return resolved.href.replace(/%7B/gi, "{").replace(/%7D/gi, "}")
}

type VectorSourceSpec = Extract<
  VectorStyle["sources"][string],
  { type: "vector" }
>

function onlyVectorSource(style: VectorStyle): [string, VectorSourceSpec] {
  const sources = Object.entries(style.sources ?? {}).filter(
    (entry): entry is [string, VectorSourceSpec] => entry[1].type === "vector",
  )
  if (sources.length !== 1)
    throw new VectorTileError(
      "unsupported",
      sources.length
        ? `Styles with several vector sources aren't supported yet (${sources.map(([id]) => id).join(", ")})`
        : "The style has no vector source",
    )
  return sources[0]
}

/** The source's tile templates and zoom range, from the style or its TileJSON. */
async function resolveSource(
  id: string,
  spec: VectorSourceSpec,
  base: string | undefined,
  options: LoadVectorStyleOptions,
): Promise<VectorSource> {
  let fields: Record<string, unknown> = { ...spec }
  let tilesBase = base
  if (!spec.tiles?.length && spec.url) {
    const tileJson = await fetchJson(
      resolveRequest(
        options.transformRequest,
        absolute(spec.url, base),
        "Source",
      ),
      options.signal,
    )
    const json = tileJson.json as Record<string, unknown>
    // The style's own zoom range and attribution win over the TileJSON's.
    fields = { ...json, ...fields, tiles: json.tiles }
    tilesBase = tileJson.url
  }
  const tiles = fields.tiles as string[] | undefined
  if (!tiles?.length)
    throw new VectorTileError("style", `Source "${id}" lists no tiles`)
  return {
    id,
    tiles: tiles.map((tile) => absolute(tile, tilesBase)),
    minZoom: (fields.minzoom as number | undefined) ?? 0,
    maxZoom: (fields.maxzoom as number | undefined) ?? 14,
    attribution: fields.attribution as string | undefined,
  }
}

/** The style's `font-faces`, with absolute URLs. */
function fontFacesOf(
  style: VectorStyle,
  base: string | undefined,
): StyleFontFace[] {
  const faces: StyleFontFace[] = []
  for (const [name, spec] of Object.entries(style["font-faces"] ?? {})) {
    const files = typeof spec === "string" ? [{ url: spec }] : spec
    for (const file of files)
      faces.push({
        name,
        url: absolute(file.url, base),
        unicodeRange:
          "unicode-range" in file
            ? file["unicode-range"]?.join(", ")
            : undefined,
      })
  }
  return faces
}

/**
 * Loads a MapLibre style (a URL or a style object) with exactly one vector
 * source, resolving relative URLs and a TileJSON `url` into tile templates.
 */
export async function loadVectorStyle(
  input: string | VectorStyle,
  options: LoadVectorStyleOptions = {},
): Promise<LoadedVectorStyle> {
  let style: VectorStyle
  let base = options.baseUrl
  if (typeof input === "string") {
    const loaded = await fetchJson(
      resolveRequest(
        options.transformRequest,
        absolute(input, options.baseUrl),
        "Style",
      ),
      options.signal,
    )
    style = loaded.json as VectorStyle
    base = loaded.url
  } else style = structuredClone(input)
  if (style?.version !== 8 || !Array.isArray(style.layers))
    throw new VectorTileError("style", "Not a MapLibre style (version 8)")
  const [id, spec] = onlyVectorSource(style)
  return {
    style,
    source: await resolveSource(id, spec, base, options),
    baseUrl: base,
    fontFaces: fontFacesOf(style, base),
  }
}
