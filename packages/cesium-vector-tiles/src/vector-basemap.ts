import {
  type ImageryProvider,
  type Request,
  RequestErrorEvent,
  Resource,
  UrlTemplateImageryProvider,
  WebMercatorTilingScheme,
} from "cesium"
import { BasemapLabels } from "./basemap-labels.ts"
import {
  type LoadedVectorStyle,
  loadVectorStyle,
  supportsVectorTiles,
  type TileId,
  tileUrl,
  VectorTilePool,
  type VectorTilePoolStats,
} from "./core/index.ts"
import type { BasemapLabelOptions, VectorTileSharpness } from "./options.ts"
import type { BasemapView } from "./view.ts"

/** MapLibre styles are written for 512 px tiles. */
const STYLE_TILE_SIZE = 512

/**
 * Painted tile size in device pixels. "auto" paints 512 on 1× screens and 1024
 * on denser ones, so one texel covers about one device pixel; "standard" and
 * "high" fix it at 512 or 1024. Powers of two keep mipmaps.
 */
function vectorTileSize(
  sharpness: VectorTileSharpness,
  pixelRatio: number,
): number {
  const high = sharpness === "high" || (sharpness === "auto" && pixelRatio > 1)
  return high ? STYLE_TILE_SIZE * 2 : STYLE_TILE_SIZE
}

function isMissingTile(error: unknown): boolean {
  return (
    error instanceof RequestErrorEvent &&
    (error.statusCode === 404 || error.statusCode === 204)
  )
}

/** The vector basemap's controls beyond the imagery provider interface. */
export interface VectorBasemap {
  /** Shows or hides its labels (created on first show) with `options`. */
  showLabels(
    view: BasemapView,
    show: boolean,
    options: BasemapLabelOptions,
  ): void
  /** Running totals from the tile painters, for diagnostics. */
  readonly stats: Readonly<VectorTilePoolStats>
  /** Stops the workers and removes the labels. Not usable afterwards. */
  destroy(): void
}

/**
 * Cesium imagery provider whose tiles a worker pool paints from a MapLibre
 * style. Tiles are 512 style pixels (declared to Cesium as 512 so it picks the
 * zoom level MapLibre would), painted at `vectorTileSize` device pixels.
 * Source tiles are fetched through Cesium's `Resource` with Cesium's own
 * request, so they share its per-server throttling; workers decode and paint.
 */
class VectorBasemapProvider
  extends UrlTemplateImageryProvider
  implements VectorBasemap
{
  private readonly pool: VectorTilePool
  private readonly templates: string[]
  private readonly maxZoom: number
  private labels: BasemapLabels | undefined

  constructor(loaded: LoadedVectorStyle, credit: string, tileSize: number) {
    super({
      url: "about:blank",
      tilingScheme: new WebMercatorTilingScheme(),
      tileWidth: STYLE_TILE_SIZE,
      tileHeight: STYLE_TILE_SIZE,
      maximumLevel: 22,
      // Basemaps are opaque: Cesium can upload RGB and skip alpha blending.
      hasAlphaChannel: false,
      enablePickFeatures: false,
      credit,
    })
    this.templates = loaded.source.tiles
    this.maxZoom = loaded.source.maxZoom
    this.pool = new VectorTilePool({
      style: loaded.style,
      maxZoom: loaded.source.maxZoom,
      tileSize,
      // WebGL ignores UNPACK_FLIP_Y for ImageBitmaps and Cesium expects them
      // pre-flipped (its own loader decodes with imageOrientation "flipY").
      flipY: true,
    })
  }

  override requestImage(
    x: number,
    y: number,
    level: number,
    request?: Request,
  ): Promise<ImageBitmap> | undefined {
    return this.pool.render({ z: level, x, y }, (source, retry) =>
      // A re-fetch after a worker evicted the tile goes outside the throttle:
      // Cesium's request object is already spent.
      this.fetchSource(source, retry ? undefined : request),
    )
  }

  private fetchSource(
    source: TileId,
    request: Request | undefined,
  ): Promise<ArrayBuffer> | undefined {
    const template =
      this.templates[(source.x + source.y) % this.templates.length]
    const pending = new Resource({
      url: tileUrl(template, source),
      request,
    }).fetchArrayBuffer()
    if (!pending) return undefined
    return pending.then(
      (data) => data ?? new ArrayBuffer(0),
      (error: unknown) => {
        // No data there (open ocean, outside coverage): paint background only.
        if (isMissingTile(error)) return new ArrayBuffer(0)
        throw error
      },
    )
  }

  get stats(): Readonly<VectorTilePoolStats> {
    return this.pool.stats
  }

  showLabels(
    view: BasemapView,
    show: boolean,
    options: BasemapLabelOptions,
  ): void {
    if (show && !this.labels)
      this.labels = new BasemapLabels(
        view,
        (tile, zoom) =>
          this.pool.labels(tile, zoom, (source) =>
            this.fetchSource(source, undefined),
          ),
        this.maxZoom,
        options,
      )
    this.labels?.configure(options)
    this.labels?.setVisible(show)
  }

  /** Stops the workers and removes the labels. Not usable afterwards. */
  destroy(): void {
    this.labels?.destroy()
    this.pool.destroy()
  }
}

/** What `createVectorBasemap` draws, and how. */
export interface CreateVectorBasemapOptions {
  /** URL of a MapLibre style with one vector source. */
  styleUrl: string
  /** Attribution shown for the basemap. */
  credit?: string
  /** Rewrites style, source and tile URLs, e.g. to add an API key. */
  transformUrl?: (url: string) => string
  /** Painted tile size; "auto" follows `pixelRatio`. Default "auto". */
  sharpness?: VectorTileSharpness
  /** Device pixel ratio for "auto". Default `devicePixelRatio`. */
  pixelRatio?: number
}

/**
 * Loads a MapLibre style and returns a provider drawing it. Throws when the
 * browser can't paint tiles off the main thread or the style can't load; the
 * caller can fall back to raster tiles.
 */
export async function createVectorBasemap({
  styleUrl,
  credit = "",
  transformUrl,
  sharpness = "auto",
  pixelRatio = globalThis.devicePixelRatio || 1,
}: CreateVectorBasemapOptions): Promise<ImageryProvider & VectorBasemap> {
  if (!supportsVectorTiles())
    throw new Error("This browser can't paint vector tiles in a worker")
  const loaded = await loadVectorStyle(styleUrl, { transformUrl })
  return new VectorBasemapProvider(
    loaded,
    credit,
    vectorTileSize(sharpness, pixelRatio),
  )
}
