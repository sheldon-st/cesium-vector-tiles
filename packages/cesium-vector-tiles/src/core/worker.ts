/**
 * Tile worker: keeps decoded source tiles in a small LRU cache, paints display
 * tiles from them into an OffscreenCanvas (handing back ImageBitmaps) and
 * resolves their label candidates.
 */
import { extractLabels, type MeasureText } from "./labels.ts"
import { type DecodedTile, decodeTile } from "./mvt.ts"
import { paintTile } from "./render.ts"
import { type CompiledStyle, compileStyle } from "./style.ts"
import type { WorkerReply, WorkerRequest } from "./types.ts"

interface WorkerScope {
  postMessage(message: WorkerReply, transfer?: Transferable[]): void
  onmessage: ((event: MessageEvent<WorkerRequest>) => void) | null
}
const scope = self as unknown as WorkerScope

let style: CompiledStyle | undefined
let tileSize = 512
let flipY = false
let cacheSize = 48
let canvas: OffscreenCanvas | undefined
let ctx: OffscreenCanvasRenderingContext2D | null = null
const tiles = new Map<string, DecodedTile>()
let evicted: string[] = []

function takeEvicted(): string[] {
  const list = evicted
  evicted = []
  return list
}

function remember(key: string, tile: DecodedTile) {
  tiles.delete(key)
  tiles.set(key, tile)
  while (tiles.size > cacheSize) {
    const oldest = tiles.keys().next().value as string
    tiles.delete(oldest)
    evicted.push(oldest)
  }
}

/** Text widths, memoized: the same names recur in every pass. */
const measureContext = new OffscreenCanvas(1, 1).getContext("2d")
const widths = new Map<string, number>()
const measure: MeasureText = (font, text) => {
  const key = `${font}\n${text}`
  let width = widths.get(key)
  if (width === undefined) {
    if (!measureContext) return text.length * 0.6 * 16
    measureContext.font = font
    width = measureContext.measureText(text).width
    if (widths.size > 20000) widths.clear()
    widths.set(key, width)
  }
  return width
}

function cached(id: number, key: string): DecodedTile | undefined {
  const tile = tiles.get(key)
  if (!tile || !style) {
    scope.postMessage({ type: "missing", id, evicted: takeEvicted() })
    return undefined
  }
  remember(key, tile)
  return tile
}

function render(request: Extract<WorkerRequest, { type: "render" }>) {
  const tile = cached(request.id, request.key)
  if (!tile || !style) return
  if (!canvas || canvas.width !== tileSize) {
    canvas = new OffscreenCanvas(tileSize, tileSize)
    ctx = canvas.getContext("2d")
  }
  if (!ctx) throw new Error("2D canvas is not available in this worker")
  const started = performance.now()
  ctx.setTransform(1, 0, 0, flipY ? -1 : 1, 0, flipY ? tileSize : 0)
  ctx.clearRect(0, 0, tileSize, tileSize)
  const { features } = paintTile(ctx, style, tile, {
    size: tileSize,
    zoom: request.tile.z,
    window: request.window,
  })
  const bitmap = canvas.transferToImageBitmap()
  scope.postMessage(
    {
      type: "rendered",
      id: request.id,
      bitmap,
      features,
      paintMs: performance.now() - started,
      evicted: takeEvicted(),
    },
    [bitmap],
  )
}

function labels(request: Extract<WorkerRequest, { type: "labels" }>) {
  const tile = cached(request.id, request.key)
  if (!tile || !style) return
  scope.postMessage({
    type: "labels",
    id: request.id,
    labels: extractLabels(
      style.symbols,
      tile,
      request.tile,
      request.zoom,
      measure,
    ),
    evicted: takeEvicted(),
  })
}

scope.onmessage = ({ data }) => {
  if (data.type === "init") {
    style = compileStyle(data.style)
    tileSize = data.tileSize
    flipY = data.flipY
    cacheSize = data.cacheSize
    tiles.clear()
    if (style.skipped.length)
      scope.postMessage({ type: "skipped", layers: style.skipped })
    return
  }
  if (data.type === "load") {
    if (style) remember(data.key, decodeTile(data.data, style.sourceLayers))
    return
  }
  try {
    if (data.type === "render") render(data)
    else labels(data)
  } catch (error) {
    scope.postMessage({
      type: "failed",
      id: data.id,
      message: error instanceof Error ? error.message : String(error),
      evicted: takeEvicted(),
    })
  }
}
