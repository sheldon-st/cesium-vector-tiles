import type { LabelCandidate } from "./labels.ts"
import { sourceWindow, type TileId, tileKey } from "./tile-math.ts"
import type { VectorStyle, WorkerReply, WorkerRequest } from "./types.ts"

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
  style: VectorStyle
  /** The vector source's maximum zoom; deeper tiles overzoom. */
  maxZoom: number
  /** Painted tile size in device pixels. */
  tileSize: number
  /** Paint upside down (engines that upload ImageBitmaps unflipped). */
  flipY?: boolean
  /** Worker count; defaults to cores − 1, between 1 and 4. */
  workers?: number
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

/**
 * Paints vector tiles and resolves their labels in a pool of workers. Each
 * source tile goes to one worker (chosen by its key), so the display tiles that
 * overzoom it, and its labels, reuse that worker's decoded copy instead of
 * fetching and decoding it again.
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
  private readonly maxZoom: number
  private readonly maxPending: number
  private pending = 0
  private nextId = 0
  private destroyed = false

  constructor(options: VectorTilePoolOptions) {
    this.maxZoom = options.maxZoom
    this.maxPending = options.maxPending ?? 32
    const cores = globalThis.navigator?.hardwareConcurrency ?? 4
    const count = options.workers ?? Math.max(1, Math.min(4, cores - 1))
    const init: WorkerRequest = {
      type: "init",
      style: options.style,
      tileSize: options.tileSize,
      flipY: options.flipY ?? false,
      cacheSize: options.cacheSize ?? 48,
    }
    this.slots = Array.from({ length: count }, () => {
      const worker = new Worker(new URL("./worker.ts", import.meta.url), {
        type: "module",
        name: "vector-tiles",
      })
      const slot: Slot = { worker, cached: new Set(), loading: new Map() }
      worker.onmessage = (event: MessageEvent<WorkerReply>) =>
        this.receive(slot, event.data)
      worker.onerror = (event) =>
        this.failAll(new Error(event.message || "Vector tile worker failed"))
      worker.postMessage(init)
      return slot
    })
  }

  /**
   * Paints the display tile `tile`. Returns `undefined` when the pool or the
   * fetcher is busy; the engine should ask again on a later frame.
   */
  render(tile: TileId, fetch: SourceFetcher): Promise<ImageBitmap> | undefined {
    if (this.destroyed || this.pending >= this.maxPending) return undefined
    const window = sourceWindow(tile, this.maxZoom)
    const key = tileKey(window.source)
    const job = this.run<ImageBitmap>(key, window.source, fetch, (id) => ({
      type: "render",
      id,
      key,
      tile,
      window,
    }))
    if (!job) return undefined
    this.pending++
    return job.finally(() => {
      this.pending--
    })
  }

  /**
   * Label candidates of the source tile `source` at camera `zoom` (MapLibre
   * convention, fractional). `undefined` when the fetcher is busy.
   */
  labels(
    source: TileId,
    zoom: number,
    fetch: SourceFetcher,
  ): Promise<LabelCandidate[]> | undefined {
    if (this.destroyed) return undefined
    const key = tileKey(source)
    return this.run<LabelCandidate[]>(key, source, fetch, (id) => ({
      type: "labels",
      id,
      key,
      tile: source,
      zoom,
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
    if (reply.type === "skipped") {
      console.warn(
        "Vector basemap: some style layers are not drawn",
        reply.layers,
      )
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
        job.resolve(reply.bitmap)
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
