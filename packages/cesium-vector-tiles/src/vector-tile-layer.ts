import type {
  FilterSpecification,
  LayerSpecification,
} from "@maplibre/maplibre-gl-style-spec"
import {
  type Credit,
  type Event,
  ImageryLayer,
  type ImageryLayerCollection,
  type Scene,
} from "cesium"
import type { StyleChange, VectorStyle, VectorTileError } from "./core/index.ts"
import {
  VectorTileImageryProvider,
  type VectorTileImageryProviderOptions,
} from "./imagery-provider.ts"
import type { LabelOptions } from "./options.ts"
import { StyleRuntime, type VectorTileStats } from "./style-runtime.ts"
import { VectorTileLabels } from "./vector-tile-labels.ts"

/** Where a layer can be added: a `Viewer`, a `CesiumWidget`, or the parts. */
export interface VectorTileLayerHost {
  readonly scene: Scene
  readonly imageryLayers: ImageryLayerCollection
}

export interface VectorTileLayerOptions
  extends VectorTileImageryProviderOptions {
  /** Draw the style's labels (default true), optionally tuned. */
  labels?: boolean | Partial<LabelOptions>
}

/** How long a repaint waits for new tiles before dropping the old ones. */
const SWAP_TIMEOUT_MS = 3000

/** ImageryLayer appearance carried over when a repaint swaps layers. */
const APPEARANCE = [
  "alpha",
  "nightAlpha",
  "dayAlpha",
  "brightness",
  "contrast",
  "hue",
  "saturation",
  "gamma",
  "splitDirection",
  "minificationFilter",
  "magnificationFilter",
  "cutoutRectangle",
  "colorToAlpha",
  "colorToAlphaThreshold",
] as const

function copyAppearance(from: ImageryLayer, to: ImageryLayer): void {
  for (const key of APPEARANCE)
    (to as unknown as Record<string, unknown>)[key] = from[key]
}

function removeImagery(
  layers: ImageryLayerCollection,
  layer: ImageryLayer | undefined,
): void {
  if (layer && !layers.isDestroyed() && layers.contains(layer))
    layers.remove(layer, true)
}

/** Resolves once the globe has loaded its tiles, or after `timeoutMs`. */
function tilesLoaded(scene: Scene, timeoutMs: number): Promise<void> {
  return new Promise((resolve) => {
    let offProgress: (() => void) | undefined
    const done = () => {
      clearTimeout(timer)
      offRender()
      offProgress?.()
      resolve()
    }
    const timer = setTimeout(done, timeoutMs)
    // Wait a frame so the new layer's tiles are queued before checking.
    const offRender = scene.postRender.addEventListener(() => {
      offRender()
      if (scene.isDestroyed() || scene.globe.tilesLoaded) return done()
      offProgress = scene.globe.tileLoadProgressEvent.addEventListener(
        (queued: number) => {
          if (queued === 0) done()
        },
      )
    })
    scene.requestRender()
  })
}

/**
 * A MapLibre style drawn in Cesium: tiles painted in workers as an imagery
 * layer, labels placed on screen above the globe. The style can be edited
 * live with MapLibre's method names; edits are batched, validated in the
 * workers, and repainted without the map going blank.
 *
 * ```ts
 * const layer = await VectorTileLayer.fromStyle(styleUrl)
 * layer.addTo(viewer)
 * layer.setPaintProperty("water", "fill-color", "#9cf")
 * ```
 */
export class VectorTileLayer {
  /** Raised with a `VectorTileError` when an edit is rejected or drawing fails. */
  readonly errorEvent: Event<(error: VectorTileError) => void>
  private readonly runtime: StyleRuntime
  private readonly options: VectorTileLayerOptions
  private draft: VectorStyle
  private host: VectorTileLayerHost | undefined
  private imagery: ImageryLayer | undefined
  /** The layer a repaint is replacing, until the new tiles are in. */
  private outgoing: ImageryLayer | undefined
  private labelLayer: VectorTileLabels | undefined
  private visible = true
  private flushing: Promise<void> | undefined
  private dirty = false
  private swapping = false
  private swapAgain = false
  private destroyed = false

  private constructor(runtime: StyleRuntime, options: VectorTileLayerOptions) {
    this.runtime = runtime
    this.options = options
    this.errorEvent = runtime.errorEvent
    this.draft = structuredClone(runtime.style)
  }

  /**
   * Loads a MapLibre style (URL or object) with one vector source. Rejects
   * with a `VectorTileError` when the browser can't paint in workers or the
   * style can't be loaded; fall back to raster imagery then.
   */
  static async fromStyle(
    style: string | VectorStyle,
    options: VectorTileLayerOptions = {},
  ): Promise<VectorTileLayer> {
    return new VectorTileLayer(await StyleRuntime.load(style, options), options)
  }

  /** The imagery layer drawing the tiles now; replaced on each repaint. */
  get imageryLayer(): ImageryLayer | undefined {
    return this.imagery
  }

  /** The labels, while the layer is added and labels are on. */
  get labels(): VectorTileLabels | undefined {
    return this.labelLayer
  }

  /** Painting totals, for diagnostics. */
  get stats(): Readonly<VectorTileStats> {
    return this.runtime.stats
  }

  get credit(): Credit | undefined {
    return this.imagery?.imageryProvider.credit
  }

  get show(): boolean {
    return this.visible
  }

  set show(show: boolean) {
    this.visible = show
    if (this.imagery) this.imagery.show = show
    if (this.labelLayer) this.labelLayer.show = show
  }

  /**
   * Adds the tiles to `host`'s imagery layers (at `index`, default on top)
   * and the labels to its scene.
   */
  addTo(host: VectorTileLayerHost, options: { index?: number } = {}): this {
    this.assertAlive()
    if (this.host) this.remove()
    this.host = host
    this.imagery = new ImageryLayer(this.newProvider())
    this.imagery.show = this.visible
    host.imageryLayers.add(this.imagery, options.index)
    const labels = this.options.labels ?? true
    if (labels !== false) {
      this.labelLayer = new VectorTileLabels(
        host.scene,
        this.runtime,
        labels === true ? {} : labels,
      )
      this.labelLayer.show = this.visible
    }
    return this
  }

  /** Takes the layer off the map; `addTo` can add it again. */
  remove(): this {
    if (this.host)
      for (const layer of [this.imagery, this.outgoing])
        removeImagery(this.host.imageryLayers, layer)
    this.labelLayer?.destroy()
    this.imagery = undefined
    this.outgoing = undefined
    this.labelLayer = undefined
    this.host = undefined
    return this
  }

  // Reading the style. Values are copies; edit through the setters.

  /** The style with every edit so far, including ones not yet drawn. */
  getStyle(): VectorStyle {
    return structuredClone(this.draft)
  }

  getLayer(id: string): LayerSpecification | undefined {
    const layer = this.find(id)
    return layer && structuredClone(layer)
  }

  getPaintProperty(id: string, name: string): unknown {
    return structuredClone(
      (this.find(id)?.paint as Record<string, unknown> | undefined)?.[name],
    )
  }

  getLayoutProperty(id: string, name: string): unknown {
    return structuredClone(
      (this.find(id)?.layout as Record<string, unknown> | undefined)?.[name],
    )
  }

  getFilter(id: string): FilterSpecification | undefined {
    const layer = this.find(id)
    return layer && "filter" in layer
      ? structuredClone(layer.filter)
      : undefined
  }

  getGlobalState(): Record<string, unknown> {
    return structuredClone(this.runtime.globalState)
  }

  // Editing: MapLibre's names and semantics. Edits made in the same task are
  // drawn together; `undefined`/`null` values reset a property.

  setPaintProperty(id: string, name: string, value: unknown): this {
    return this.editGroup(id, "paint", name, value)
  }

  setLayoutProperty(id: string, name: string, value: unknown): this {
    return this.editGroup(id, "layout", name, value)
  }

  setFilter(id: string, filter: FilterSpecification | null | undefined): this {
    return this.edit(id, (layer) => {
      const next = { ...layer } as LayerSpecification & {
        filter?: FilterSpecification
      }
      if (filter == null) delete next.filter
      else next.filter = structuredClone(filter)
      return next
    })
  }

  setLayerZoomRange(id: string, minzoom: number, maxzoom: number): this {
    return this.edit(id, (layer) => ({ ...layer, minzoom, maxzoom }))
  }

  /** Adds a style layer before `beforeId` (default: on top). */
  addLayer(layer: LayerSpecification, beforeId?: string): this {
    this.assertAlive()
    if (this.find(layer.id))
      throw new Error(`There is already a layer "${layer.id}" in the style`)
    const layers = [...this.draft.layers]
    const at = beforeId === undefined ? layers.length : this.indexOf(beforeId)
    layers.splice(at, 0, structuredClone(layer))
    return this.setLayers(layers)
  }

  removeLayer(id: string): this {
    this.assertAlive()
    const layers = [...this.draft.layers]
    layers.splice(this.indexOf(id), 1)
    return this.setLayers(layers)
  }

  /** Moves a style layer before `beforeId` (default: to the top). */
  moveLayer(id: string, beforeId?: string): this {
    this.assertAlive()
    if (id === beforeId) return this
    const layers = [...this.draft.layers]
    const [layer] = layers.splice(this.indexOf(id), 1)
    const at =
      beforeId === undefined
        ? layers.length
        : layers.findIndex((l) => l.id === beforeId)
    if (at < 0) throw new Error(`No layer "${beforeId}" in the style`)
    layers.splice(at, 0, layer)
    return this.setLayers(layers)
  }

  /** Sets a `global-state` value; only the layers reading it are redrawn. */
  setGlobalStateProperty(key: string, value: unknown): this {
    this.assertAlive()
    this.redraw(this.runtime.setGlobalState({ [key]: value }))
    return this
  }

  /**
   * Draws another style (URL or object). Decoded tiles are reused when the
   * source is the same. Rejects, keeping the current style, if it's invalid.
   * `baseUrl` resolves a style object's relative URLs (default: the one the
   * layer was created with).
   */
  async setStyle(
    style: string | VectorStyle,
    options: { baseUrl?: string } = {},
  ): Promise<void> {
    this.assertAlive()
    await this.idle()
    try {
      this.redraw(await this.runtime.setStyle(style, options.baseUrl))
    } finally {
      this.draft = structuredClone(this.runtime.style)
    }
  }

  /** Resolves once every edit so far has been handed to the workers. */
  async idle(): Promise<void> {
    while (this.flushing) await this.flushing
  }

  /** Removes the layer and releases its workers. Not usable afterwards. */
  destroy(): void {
    if (this.destroyed) return
    this.remove()
    this.destroyed = true
    this.runtime.destroy()
  }

  isDestroyed(): boolean {
    return this.destroyed
  }

  private find(id: string): LayerSpecification | undefined {
    return this.draft.layers.find((layer) => layer.id === id)
  }

  private indexOf(id: string): number {
    const index = this.draft.layers.findIndex((layer) => layer.id === id)
    if (index < 0) throw new Error(`No layer "${id}" in the style`)
    return index
  }

  private setLayers(layers: LayerSpecification[]): this {
    this.draft = { ...this.draft, layers }
    this.schedule()
    return this
  }

  private editGroup(
    id: string,
    group: "paint" | "layout",
    name: string,
    value: unknown,
  ): this {
    return this.edit(id, (layer) => {
      const values = {
        ...((layer as Record<string, unknown>)[group] as object | undefined),
      } as Record<string, unknown>
      if (value == null) delete values[name]
      else values[name] = structuredClone(value)
      return { ...layer, [group]: values } as LayerSpecification
    })
  }

  private edit(
    id: string,
    change: (layer: LayerSpecification) => LayerSpecification,
  ): this {
    this.assertAlive()
    const index = this.indexOf(id)
    const layers = [...this.draft.layers]
    layers[index] = change(layers[index])
    return this.setLayers(layers)
  }

  /** Hands the draft to the workers once per task, one batch at a time. */
  private schedule(): void {
    this.dirty = true
    if (this.flushing) return
    this.flushing = (async () => {
      await Promise.resolve()
      while (this.dirty && !this.destroyed) {
        this.dirty = false
        const draft = this.draft
        try {
          this.redraw(await this.runtime.apply(draft))
        } catch (error) {
          this.errorEvent.raiseEvent(error as VectorTileError)
          // Drop the rejected edits (and any made since, built on them).
          this.draft = structuredClone(this.runtime.style)
          this.dirty = false
        }
      }
      this.flushing = undefined
    })()
  }

  private redraw(change: StyleChange): void {
    if (this.destroyed || !this.host) return
    if (change.labels && this.labelLayer) {
      const labels = this.labelLayer
      void this.runtime.fontsReady.then(() => labels.invalidate())
    }
    if (change.tiles) void this.swap()
  }

  /**
   * Repaints every tile: Cesium caches them per imagery layer, so a new layer
   * goes in above the current one and the old one is removed once the new
   * tiles have loaded. The old one shows through until then.
   */
  private async swap(): Promise<void> {
    if (this.swapping) {
      this.swapAgain = true
      return
    }
    const host = this.host
    const old = this.imagery
    if (!host || !old) return
    this.swapping = true
    const next = new ImageryLayer(this.newProvider())
    copyAppearance(old, next)
    next.show = this.visible
    host.imageryLayers.add(next, host.imageryLayers.indexOf(old) + 1)
    this.imagery = next
    this.outgoing = old
    await tilesLoaded(host.scene, SWAP_TIMEOUT_MS)
    removeImagery(host.imageryLayers, old)
    if (this.outgoing === old) this.outgoing = undefined
    this.swapping = false
    if (this.swapAgain && this.host) {
      this.swapAgain = false
      await this.swap()
    }
  }

  private newProvider(): VectorTileImageryProvider {
    return new VectorTileImageryProvider(this.runtime, this.options, false)
  }

  private assertAlive(): void {
    if (this.destroyed) throw new Error("This VectorTileLayer was destroyed")
  }
}
