import { Event, type Request, RequestErrorEvent, Resource } from "cesium"
import {
  type FontFamilyResolver,
  fontTable,
  initialState,
  type LabelCandidate,
  type LoadedVectorStyle,
  loadFontFaces,
  loadVectorStyle,
  NO_CHANGE,
  resolveRequest,
  type StyleChange,
  type StyleReport,
  sharedVectorTilePool,
  stateChange,
  styleChange,
  supportsVectorTiles,
  type TileId,
  type TransformRequest,
  tileUrl,
  type VectorStyle,
  VectorTileError,
  type VectorTilePool,
} from "./core/index.ts"
import type { LabelSource } from "./vector-tile-labels.ts"

/** Running totals of a style's painting, for diagnostics. */
export interface VectorTileStats {
  /** Tiles painted. */
  tiles: number
  /** Worker time spent painting them, in milliseconds. */
  paintMs: number
  /** Features drawn. */
  features: number
}

/** How a style is loaded and drawn, shared by every entry point. */
export interface StyleOptions {
  /** Rewrites style, TileJSON, tile and font requests (e.g. to add a key). */
  transformRequest?: TransformRequest
  /** Base for relative URLs in a style object. */
  baseUrl?: string
  /**
   * Maps a style font name ("Open Sans Semibold") to a CSS family. Load the
   * web fonts you name yourself (e.g. from Fontsource). Fonts the style lists
   * in `font-faces` are loaded for you.
   */
  fontFamily?: FontFamilyResolver
  /** Initial `global-state` values, over the style's `state` defaults. */
  globalState?: Record<string, unknown>
  /**
   * Worker pool to paint with. Layers share one by default; pass your own to
   * size it or to supply the worker (`createWorker`).
   */
  workers?: VectorTilePool
}

function isMissingTile(error: unknown): boolean {
  return (
    error instanceof RequestErrorEvent &&
    (error.statusCode === 404 || error.statusCode === 204)
  )
}

function hash(text: string): string {
  let h = 0
  for (let i = 0; i < text.length; i++) h = (h * 31 + text.charCodeAt(i)) | 0
  return (h >>> 0).toString(36)
}

const documentFonts = (): FontFaceSet | undefined =>
  typeof document === "undefined" ? undefined : document.fonts

/**
 * One loaded style in a worker pool: fetches its source tiles, paints them,
 * resolves labels, and applies edits. Providers and labels draw from it.
 * @internal
 */
export class StyleRuntime implements LabelSource {
  /** Raised with a `VectorTileError` when loading, editing or drawing fails. */
  readonly errorEvent = new Event<(error: VectorTileError) => void>()
  readonly stats: VectorTileStats = { tiles: 0, paintMs: 0, features: 0 }
  private readonly pool: VectorTilePool
  private readonly id: number
  private readonly options: StyleOptions
  private loaded: LoadedVectorStyle
  private overrides: Record<string, unknown>
  private report: StyleReport = { errors: [], skipped: [], stateRefs: {} }
  private sourceKey: string
  private warned = new Set<string>()
  private readonly offPoolError: () => void
  /** Resolves once the style's web fonts are loaded in the page. */
  fontsReady: Promise<void> = Promise.resolve()
  private destroyed = false

  private constructor(loaded: LoadedVectorStyle, options: StyleOptions) {
    this.loaded = loaded
    this.options = options
    this.overrides = { ...options.globalState }
    this.pool = options.workers?.retain() ?? sharedVectorTilePool()
    this.id = this.pool.addStyle()
    this.sourceKey = hash(loaded.source.tiles.join(" "))
    this.offPoolError = this.pool.onError((error) =>
      this.errorEvent.raiseEvent(error),
    )
  }

  static async load(
    input: string | VectorStyle,
    options: StyleOptions = {},
  ): Promise<StyleRuntime> {
    if (!supportsVectorTiles())
      throw new VectorTileError(
        "unsupported",
        "This browser can't paint vector tiles in a worker",
      )
    const loaded = await loadVectorStyle(input, options)
    const runtime = new StyleRuntime(loaded, options)
    try {
      await runtime.send(loaded)
    } catch (error) {
      runtime.destroy()
      throw error
    }
    return runtime
  }

  /** The style as drawn now (a copy is the caller's to keep). */
  get style(): VectorStyle {
    return this.loaded.style
  }

  get labelsReady(): Promise<void> {
    return this.fontsReady
  }

  get sourceMaxZoom(): number {
    return this.loaded.source.maxZoom
  }

  get attribution(): string | undefined {
    return this.loaded.source.attribution
  }

  get globalState(): Readonly<Record<string, unknown>> {
    return this.overrides
  }

  /**
   * Draws `next` from now on (validated in the workers first). Resolves with
   * what it changes; throws a "style" `VectorTileError` if it's invalid, and
   * the previous style stays.
   */
  async apply(next: VectorStyle): Promise<StyleChange> {
    return this.replace({ ...this.loaded, style: next })
  }

  /** Loads and draws another style (a URL, or an object and its base URL). */
  async setStyle(
    input: string | VectorStyle,
    baseUrl = this.options.baseUrl,
  ): Promise<StyleChange> {
    return this.replace(
      await loadVectorStyle(input, { ...this.options, baseUrl }),
    )
  }

  /** Sets global state values; returns what they change. */
  setGlobalState(values: Record<string, unknown>): StyleChange {
    const next = { ...this.overrides, ...values }
    const change = stateChange(this.report.stateRefs, this.overrides, next)
    this.overrides = next
    this.pool.setState(this.id, this.stateFor(this.loaded.style))
    return change
  }

  /** Paints a display tile, or `undefined` when busy. */
  render(
    tile: TileId,
    tileSize: number,
    request: Request | undefined,
  ): Promise<ImageBitmap> | undefined {
    if (this.destroyed) return undefined
    return this.pool
      .render(
        {
          style: this.id,
          source: this.sourceKey,
          tile,
          maxZoom: this.loaded.source.maxZoom,
          tileSize,
          // WebGL ignores UNPACK_FLIP_Y for ImageBitmaps and Cesium expects
          // them pre-flipped (its loader decodes with imageOrientation flipY).
          flipY: true,
        },
        (source, retry) =>
          // A re-fetch after a worker evicted the tile goes outside the
          // throttle: Cesium's request object is already spent.
          this.fetchSource(source, retry ? undefined : request),
      )
      ?.then((painted) => {
        this.stats.tiles++
        this.stats.paintMs += painted.paintMs
        this.stats.features += painted.features
        return painted.bitmap
      })
  }

  /** Label candidates of a source tile, or `undefined` when busy. */
  requestLabels(
    tile: TileId,
    zoom: number,
  ): Promise<LabelCandidate[]> | undefined {
    if (this.destroyed) return undefined
    return this.pool.labels(
      { style: this.id, source: this.sourceKey, tile, zoom },
      (source) => this.fetchSource(source, undefined),
    )
  }

  destroy(): void {
    if (this.destroyed) return
    this.destroyed = true
    this.offPoolError()
    this.pool.dropStyle(this.id)
    this.pool.release()
  }

  private async replace(next: LoadedVectorStyle): Promise<StyleChange> {
    if (this.destroyed) return NO_CHANGE
    const previous = this.loaded
    await this.send(next)
    const change = styleChange(previous.style, next.style)
    this.loaded = next
    this.sourceKey = hash(next.source.tiles.join(" "))
    return change
  }

  private stateFor(style: VectorStyle): Record<string, unknown> {
    return initialState(style, this.overrides)
  }

  /** Hands `loaded` to the workers; throws if they reject it. */
  private async send(loaded: LoadedVectorStyle): Promise<void> {
    const transform = this.options.transformRequest
    const faces = loaded.fontFaces.map((face) => ({
      ...face,
      url: resolveRequest(transform, face.url, "FontFace").url,
    }))
    if (faces.length) this.fontsReady = loadFontFaces(documentFonts(), faces)
    const report = await this.pool.setStyle(this.id, {
      document: loaded.style,
      source: loaded.source.id,
      state: this.stateFor(loaded.style),
      fonts: fontTable(loaded.style, faces, this.options.fontFamily),
      faces,
    })
    if (report.errors.length)
      throw new VectorTileError("style", report.errors.join("\n"))
    this.report = report
    for (const { id, reason } of report.skipped) {
      if (this.warned.has(id)) continue
      this.warned.add(id)
      this.errorEvent.raiseEvent(
        new VectorTileError("unsupported", `Not drawn: ${reason}`, id),
      )
    }
  }

  private fetchSource(
    source: TileId,
    request: Request | undefined,
  ): Promise<ArrayBuffer> | undefined {
    const { tiles } = this.loaded.source
    const template = tiles[(source.x + source.y) % tiles.length]
    const params = resolveRequest(
      this.options.transformRequest,
      tileUrl(template, source),
      "Tile",
    )
    const pending = new Resource({
      url: params.url,
      headers: params.headers,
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
}
