import { VectorTileError } from "./errors.ts"
import type { LabelCandidate } from "./labels.ts"
import { sourceWindow, type TileId, tileKey } from "./tile-math.ts"
import type {
  StyleReport,
  StyleSetup,
  WorkerReply,
  WorkerRequest,
} from "./types.ts"

/**
 * Fetches a source tile's bytes. Return `undefined` to say "not now" (e.g. the
 * engine's request queue is full); the caller should try again later.
 * `retry` is true when a worker lost a tile it had and it must be re-fetched.
 */
export type SourceFetcher = (
  source: TileId,
  retry: boolean,
) => Promise<ArrayBuffer> | undefined

export interface VectorTilePoolOptions {
  /** Worker count; defaults to cores − 1, between 1 and 4. */
  workers?: number
  /**
   * Creates one tile worker. Override it when the bundled worker URL can't be
   * used (a strict CSP, a CDN, a bundler that doesn't emit workers).
   */
  createWorker?: () => Worker
  /** Decoded source tiles each worker keeps (default 48). */
  cacheSize?: number
  /** Most tiles in flight before `render` answers "not now" (default 32). */
  maxPending?: number
}

export interface VectorTilePoolStats {
  rendered: number
  paintMs: number
  features: number
  refetched: number
}

/** Where a tile job reads from and which style draws it. */
export interface TileJob {
  /** A style id from `addStyle`. */
  style: number
  /** Identifies the source, so styles reading the same one share its tiles. */
  source: string
}

export interface RenderJob extends TileJob {
  tile: TileId
  /** The source's maximum zoom; deeper tiles overzoom. */
  maxZoom: number
  /** Painted tile size in device pixels. */
  tileSize: number
  /** Paint upside down (engines that upload ImageBitmaps unflipped). */
  flipY: boolean
}

export interface LabelJob extends TileJob {
  /** The source tile. */
  tile: TileId
  /** Camera zoom (MapLibre convention, fractional). */
  zoom: number
}

export interface RenderedTile {
  bitmap: ImageBitmap
  features: number
  paintMs: number
}

interface Slot {
  worker: Worker
  /** Source keys this worker holds (kept in step with its evictions). */
  cached: Set<string>
  loading: Map<string, Promise<void>>
}

interface Job {
  resolve(value: unknown): void
  reject(error: Error): void
}

type JobRequest = Extract<WorkerRequest, { type: "render" | "labels" }>

class MissingSourceError extends Error {}

function hash(text: string): number {
  let h = 0
  for (let i = 0; i < text.length; i++) h = (h * 31 + text.charCodeAt(i)) | 0
  return Math.abs(h)
}

/** True when this browser can paint vector tiles off the main thread. */
export function supportsVectorTiles(): boolean {
  return (
    typeof Worker !== "undefined" &&
    typeof OffscreenCanvas !== "undefined" &&
    typeof OffscreenCanvas.prototype.transferToImageBitmap === "function"
  )
}

function bundledWorker(): Worker {
  return new Worker(new URL("./worker.ts", import.meta.url), {
    type: "module",
    name: "vector-tiles",
  })
}

/**
 * Paints vector tiles and resolves their labels in a pool of workers, for any
 * number of styles. Each source tile goes to one worker (chosen by its key),
 * so the display tiles that overzoom it, its labels, and every style reading
 * it reuse that worker's decoded copy instead of fetching it again.
 *
 * Reference-counted: `retain` for each user, `release` when done; the last
 * release terminates the workers.
 */
export class VectorTilePool {
  readonly stats: VectorTilePoolStats = {
    rendered: 0,
    paintMs: 0,
    features: 0,
    refetched: 0,
  }
  private readonly slots: Slot[]
  private readonly jobs = new Map<number, Job>()
  private readonly styleReplies = new Map<
    string,
    (report: StyleReport) => void
  >()
  private readonly errorListeners = new Set<(error: VectorTileError) => void>()
  private readonly maxPending: number
  private pending = 0
  private nextId = 0
  private nextStyle = 0
  private nextSeq = 0
  private users = 0
  private destroyed = false

  constructor(options: VectorTilePoolOptions = {}) {
    this.maxPending = options.maxPending ?? 32
    const cores = globalThis.navigator?.hardwareConcurrency ?? 4
    const count = options.workers ?? Math.max(1, Math.min(4, cores - 1))
    const create = options.createWorker ?? bundledWorker
    const config: WorkerRequest = {
      type: "config",
      cacheSize: options.cacheSize ?? 48,
    }
    this.slots = Array.from({ length: count }, () => {
      const worker = create()
      const slot: Slot = { worker, cached: new Set(), loading: new Map() }
      worker.onmessage = (event: MessageEvent<WorkerReply>) =>
        this.receive(slot, event.data)
      worker.onerror = (event) => {
        const error = new VectorTileError(
          "worker",
          event.message || "Vector tile worker failed",
        )
        for (const listener of this.errorListeners) listener(error)
        this.failAll(error)
      }
      worker.postMessage(config)
      return slot
    })
  }

  get isDestroyed(): boolean {
    return this.destroyed
  }

  /** Counts a user; pair with `release`. */
  retain(): this {
    this.users++
    return this
  }

  /** Drops a user; the last one terminates the workers. */
  release(): void {
    this.users = Math.max(0, this.users - 1)
    if (this.users === 0) this.destroy()
  }

  /** Calls back when a worker fails; returns an unsubscribe function. */
  onError(listener: (error: VectorTileError) => void): () => void {
    this.errorListeners.add(listener)
    return () => this.errorListeners.delete(listener)
  }

  /** A new style id for `setStyle`. */
  addStyle(): number {
    return ++this.nextStyle
  }

  /**
   * Gives every worker the style (validated and compiled there). Resolves
   * with the first worker's report; with errors, workers keep the previous
   * style. Jobs sent afterwards use the new one.
   */
  setStyle(style: number, setup: StyleSetup): Promise<StyleReport> {
    if (this.destroyed)
      return Promise.reject(new Error("Vector tile pool destroyed"))
    const seq = ++this.nextSeq
    const message: WorkerRequest = { type: "style", style, seq, ...setup }
    const report = new Promise<StyleReport>((resolve) => {
      this.styleReplies.set(`${style}:${seq}`, resolve)
    })
    for (const slot of this.slots) slot.worker.postMessage(message)
    return report
  }

  /** Replaces a style's global state; later jobs see the new values. */
  setState(style: number, state: Record<string, unknown>): void {
    if (this.destroyed) return
    const message: WorkerRequest = { type: "state", style, state }
    for (const slot of this.slots) slot.worker.postMessage(message)
  }

  /** Forgets a style. */
  dropStyle(style: number): void {
    if (this.destroyed) return
    const message: WorkerRequest = { type: "drop", style }
    for (const slot of this.slots) slot.worker.postMessage(message)
  }

  /**
   * Paints the display tile `job.tile`. Returns `undefined` when the pool or
   * the fetcher is busy; the engine should ask again on a later frame.
   */
  render(
    job: RenderJob,
    fetch: SourceFetcher,
  ): Promise<RenderedTile> | undefined {
    if (this.destroyed || this.pending >= this.maxPending) return undefined
    const window = sourceWindow(job.tile, job.maxZoom)
    const key = `${job.source}|${tileKey(window.source)}`
    const pending = this.run<RenderedTile>(key, window.source, fetch, (id) => ({
      type: "render",
      id,
      style: job.style,
      key,
      tile: job.tile,
      window,
      tileSize: job.tileSize,
      flipY: job.flipY,
    }))
    if (!pending) return undefined
    this.pending++
    return pending.finally(() => {
      this.pending--
    })
  }

  /**
   * Label candidates of the source tile `job.tile` at camera `job.zoom`.
   * `undefined` when the fetcher is busy.
   */
  labels(
    job: LabelJob,
    fetch: SourceFetcher,
  ): Promise<LabelCandidate[]> | undefined {
    if (this.destroyed) return undefined
    const key = `${job.source}|${tileKey(job.tile)}`
    return this.run<LabelCandidate[]>(key, job.tile, fetch, (id) => ({
      type: "labels",
      id,
      style: job.style,
      key,
      tile: job.tile,
      zoom: job.zoom,
    }))
  }

  destroy(): void {
    if (this.destroyed) return
    this.destroyed = true
    for (const slot of this.slots) slot.worker.terminate()
    this.failAll(new Error("Vector tile pool destroyed"))
  }

  /** Makes sure the source tile is in its worker, then sends the job. */
  private run<T>(
    key: string,
    source: TileId,
    fetch: SourceFetcher,
    request: (id: number) => JobRequest,
  ): Promise<T> | undefined {
    const slot = this.slots[hash(key) % this.slots.length]
    const ready = this.load(slot, key, source, fetch, false)
    if (!ready) return undefined
    const send = () => this.post<T>(slot, request(++this.nextId))
    return ready.then(send).catch((error: unknown) => {
      if (!(error instanceof MissingSourceError)) throw error
      // The worker evicted it between our bookkeeping and the job.
      slot.cached.delete(key)
      this.stats.refetched++
      const again = this.load(slot, key, source, fetch, true)
      if (!again) throw new Error(`Vector tile ${key} could not be re-fetched`)
      return again.then(send)
    })
  }

  private load(
    slot: Slot,
    key: string,
    source: TileId,
    fetch: SourceFetcher,
    retry: boolean,
  ): Promise<void> | undefined {
    if (slot.cached.has(key)) return Promise.resolve()
    const loading = slot.loading.get(key)
    if (loading) return loading
    const data = fetch(source, retry)
    if (!data) return undefined
    const promise = data
      .then((buffer) => {
        if (this.destroyed) return
        const message: WorkerRequest = { type: "load", key, data: buffer }
        slot.worker.postMessage(message, [buffer])
        slot.cached.add(key)
      })
      .finally(() => slot.loading.delete(key))
    slot.loading.set(key, promise)
    return promise
  }

  private post<T>(slot: Slot, request: JobRequest): Promise<T> {
    if (this.destroyed)
      return Promise.reject(new Error("Vector tile pool destroyed"))
    return new Promise<T>((resolve, reject) => {
      this.jobs.set(request.id, {
        resolve: resolve as (value: unknown) => void,
        reject,
      })
      slot.worker.postMessage(request)
    })
  }

  private receive(slot: Slot, reply: WorkerReply): void {
    if (reply.type === "styled") {
      const key = `${reply.style}:${reply.seq}`
      const resolve = this.styleReplies.get(key)
      this.styleReplies.delete(key)
      resolve?.(reply)
      return
    }
    for (const key of reply.evicted) slot.cached.delete(key)
    const job = this.jobs.get(reply.id)
    if (!job) return
    this.jobs.delete(reply.id)
    switch (reply.type) {
      case "rendered":
        this.stats.rendered++
        this.stats.paintMs += reply.paintMs
        this.stats.features += reply.features
        job.resolve({
          bitmap: reply.bitmap,
          features: reply.features,
          paintMs: reply.paintMs,
        })
        return
      case "labels":
        job.resolve(reply.labels)
        return
      case "missing":
        job.reject(new MissingSourceError())
        return
      case "failed":
        job.reject(new Error(reply.message))
    }
  }

  private failAll(error: Error): void {
    for (const job of this.jobs.values()) job.reject(error)
    this.jobs.clear()
  }
}

let shared: VectorTilePool | undefined

/**
 * The pool layers use unless given one, created on first use. Retained for
 * the caller, who must `release` it.
 */
export function sharedVectorTilePool(): VectorTilePool {
  if (!shared || shared.isDestroyed) shared = new VectorTilePool()
  return shared.retain()
}
