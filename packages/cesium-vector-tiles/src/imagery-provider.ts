import {
  type Proxy as CesiumProxy,
  Credit,
  Event,
  type ImageryLayerFeatureInfo,
  type ImageryProvider,
  type Rectangle,
  type Request,
  type TileDiscardPolicy,
  WebMercatorTilingScheme,
} from "cesium"
import type {
  LabelCandidate,
  TileId,
  VectorStyle,
  VectorTileError,
} from "./core/index.ts"
import {
  type StyleOptions,
  StyleRuntime,
  type VectorTileStats,
} from "./style-runtime.ts"
import type { LabelSource } from "./vector-tile-labels.ts"

/** MapLibre styles are written for 512 px tiles. */
const STYLE_TILE_SIZE = 512

export interface VectorTileImageryProviderOptions extends StyleOptions {
  /**
   * Device pixels per CSS pixel to paint for. Above 1, tiles are painted at
   * 1024 px so one texel covers about one device pixel. Default
   * `devicePixelRatio`.
   */
  pixelRatio?: number
  /** Attribution; defaults to the style source's. */
  credit?: string | Credit
  /** Deepest level drawn (overzoomed past the source's). Default 22. */
  maximumLevel?: number
}

/** Whether the style paints an opaque background under everything. */
function hasOpaqueBackground(style: VectorStyle): boolean {
  const background = style.layers.find((layer) => layer.type === "background")
  if (!background || background.layout?.visibility === "none") return false
  const opacity = background.paint?.["background-opacity"]
  return opacity === undefined || opacity === 1
}

/**
 * A Cesium imagery provider drawing a MapLibre style's vector tiles: a worker
 * pool paints its background, fill and line layers. Drapes on terrain like
 * any imagery. Pair it with `VectorTileLabels` for the style's labels, or use
 * `VectorTileLayer`, which does both and supports style edits.
 *
 * ```ts
 * const provider = await VectorTileImageryProvider.fromStyle(styleUrl)
 * viewer.imageryLayers.addImageryProvider(provider)
 * new VectorTileLabels(viewer.scene, provider)
 * ```
 *
 * The style it draws is fixed: Cesium caches painted tiles per imagery layer,
 * so `VectorTileLayer` applies edits by swapping in a new one.
 */
export class VectorTileImageryProvider implements ImageryProvider, LabelSource {
  readonly tilingScheme = new WebMercatorTilingScheme()
  readonly rectangle: Rectangle = this.tilingScheme.rectangle
  /** Declared as 512 so Cesium picks the level MapLibre would. */
  readonly tileWidth = STYLE_TILE_SIZE
  readonly tileHeight = STYLE_TILE_SIZE
  readonly minimumLevel = 0
  readonly maximumLevel: number
  readonly hasAlphaChannel: boolean
  readonly credit: Credit
  /** Tile failures, raised by Cesium (`TileProviderError`). */
  readonly errorEvent = new Event()
  // Not used: tiles are never discarded or proxied.
  readonly tileDiscardPolicy = undefined as unknown as TileDiscardPolicy
  readonly proxy = undefined as unknown as CesiumProxy
  private readonly runtime: StyleRuntime
  private readonly ownsRuntime: boolean
  private readonly tileSize: number
  private destroyed = false

  /** @internal Use `fromStyle`. */
  constructor(
    runtime: StyleRuntime,
    options: VectorTileImageryProviderOptions,
    ownsRuntime: boolean,
  ) {
    this.runtime = runtime
    this.ownsRuntime = ownsRuntime
    const pixelRatio = options.pixelRatio ?? globalThis.devicePixelRatio ?? 1
    this.tileSize = pixelRatio > 1 ? STYLE_TILE_SIZE * 2 : STYLE_TILE_SIZE
    this.maximumLevel = options.maximumLevel ?? 22
    // An opaque basemap lets Cesium upload RGB and skip blending.
    this.hasAlphaChannel = !hasOpaqueBackground(runtime.style)
    const credit = options.credit ?? runtime.attribution ?? ""
    this.credit = typeof credit === "string" ? new Credit(credit) : credit
  }

  /**
   * Loads a MapLibre style (URL or object) with one vector source. Rejects
   * with a `VectorTileError` when the browser can't paint in workers or the
   * style can't be loaded; fall back to raster imagery then.
   */
  static async fromStyle(
    style: string | VectorStyle,
    options: VectorTileImageryProviderOptions = {},
  ): Promise<VectorTileImageryProvider> {
    const runtime = await StyleRuntime.load(style, options)
    return new VectorTileImageryProvider(runtime, options, true)
  }

  /** Problems with the style: unsupported layers, worker failures. */
  get styleErrorEvent(): Event<(error: VectorTileError) => void> {
    return this.runtime.errorEvent
  }

  /** The style drawn, as loaded. */
  get style(): VectorStyle {
    return structuredClone(this.runtime.style)
  }

  get sourceMaxZoom(): number {
    return this.runtime.sourceMaxZoom
  }

  /** Painting totals for the style (shared by providers of one layer). */
  get stats(): Readonly<VectorTileStats> {
    return this.runtime.stats
  }

  get labelsReady(): Promise<void> {
    return this.runtime.fontsReady
  }

  getTileCredits(): Credit[] {
    return []
  }

  requestImage(
    x: number,
    y: number,
    level: number,
    request?: Request,
  ): Promise<ImageBitmap> | undefined {
    if (this.destroyed) return undefined
    return this.runtime.render({ z: level, x, y }, this.tileSize, request)
  }

  /** Not yet supported: returns `undefined`. */
  pickFeatures(): Promise<ImageryLayerFeatureInfo[]> | undefined {
    return undefined
  }

  requestLabels(
    tile: TileId,
    zoom: number,
  ): Promise<LabelCandidate[]> | undefined {
    if (this.destroyed) return undefined
    return this.runtime.requestLabels(tile, zoom)
  }

  isDestroyed(): boolean {
    return this.destroyed
  }

  /**
   * Releases the provider's workers (when no other layer shares them).
   * Remove its imagery layer first; Cesium doesn't destroy providers.
   */
  destroy(): void {
    if (this.destroyed) return
    this.destroyed = true
    if (this.ownsRuntime) this.runtime.destroy()
  }
}
