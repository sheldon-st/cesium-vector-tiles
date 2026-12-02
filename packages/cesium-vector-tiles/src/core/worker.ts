/**
 * Tile worker: keeps decoded source tiles in a small LRU cache, paints display
 * tiles from them into an OffscreenCanvas (handing back ImageBitmaps) and
 * resolves their label candidates. One worker serves every style in its pool;
 * decoded tiles are shared by the styles reading the same source.
 */
import { validateStyleMin } from "@maplibre/maplibre-gl-style-spec"
import { loadFontFaces } from "./fonts.ts"
import { extractLabels, type MeasureText } from "./labels.ts"
import { type DecodedTile, decodeTile } from "./mvt.ts"
import { paintTile } from "./render.ts"
import { type CompiledStyle, compileStyle } from "./style.ts"
import type { StyleSetup, WorkerReply, WorkerRequest } from "./types.ts"

interface WorkerScope {
  postMessage(message: WorkerReply, transfer?: Transferable[]): void
  onmessage: ((event: MessageEvent<WorkerRequest>) => void) | null
  fonts?: { add(font: FontFace): void }
}
const scope = self as unknown as WorkerScope

interface StyleEntry {
  compiled: CompiledStyle
  /** Global state; compiled expressions read it, so it's changed in place. */
  state: Record<string, unknown>
  faces: StyleSetup["faces"]
  /** Resolves once the style's web fonts have loaded, for measuring text. */
  fonts: Promise<void>
}

const styles = new Map<number, StyleEntry>()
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

/** Replaces `target`'s keys with `values`', keeping the object. */
function replaceState(
  target: Record<string, unknown>,
  values: Record<string, unknown>,
): void {
  for (const key of Object.keys(target))
    if (!(key in values)) delete target[key]
  Object.assign(target, values)
}

function setStyle(
  request: Extract<WorkerRequest, { type: "style" }>,
): Extract<WorkerReply, { type: "styled" }> {
  const errors = validateStyleMin(request.document).map((e) => e.message)
  const reply = {
    type: "styled",
    style: request.style,
    seq: request.seq,
  } as const
  if (errors.length) return { ...reply, errors, skipped: [], stateRefs: {} }
  const previous = styles.get(request.style)
  const state = previous?.state ?? {}
  replaceState(state, request.state)
  const setup: StyleSetup = request
  const compiled = compileStyle(setup.document, {
    source: setup.source,
    state,
    fonts: setup.fonts,
  })
  const fonts =
    previous && sameFaces(previous, setup)
      ? previous.fonts
      : loadFontFaces(scope.fonts, setup.faces).then(() => widths.clear())
  styles.set(request.style, { compiled, state, fonts, faces: setup.faces })
  return {
    ...reply,
    errors: [],
    skipped: compiled.skipped,
    stateRefs: compiled.stateRefs,
  }
}

function sameFaces(entry: StyleEntry, setup: StyleSetup): boolean {
  return JSON.stringify(entry.faces) === JSON.stringify(setup.faces)
}

function cached(id: number, key: string): DecodedTile | undefined {
  const tile = tiles.get(key)
  if (!tile) {
    scope.postMessage({ type: "missing", id, evicted: takeEvicted() })
    return undefined
  }
  remember(key, tile)
  return tile
}

function styleOf(style: number): StyleEntry {
  const entry = styles.get(style)
  if (!entry) throw new Error(`Unknown style ${style}`)
  return entry
}

function render(request: Extract<WorkerRequest, { type: "render" }>) {
  const { compiled } = styleOf(request.style)
  const tile = cached(request.id, request.key)
  if (!tile) return
  const size = request.tileSize
  if (!canvas || canvas.width !== size) {
    canvas = new OffscreenCanvas(size, size)
    ctx = canvas.getContext("2d")
  }
  if (!ctx) throw new Error("2D canvas is not available in this worker")
  const started = performance.now()
  ctx.setTransform(1, 0, 0, request.flipY ? -1 : 1, 0, request.flipY ? size : 0)
  ctx.clearRect(0, 0, size, size)
  const { features } = paintTile(ctx, compiled, tile, {
    size,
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

async function labels(request: Extract<WorkerRequest, { type: "labels" }>) {
  const entry = styleOf(request.style)
  // Measure with the style's web fonts, not their fallbacks.
  await entry.fonts
  const tile = cached(request.id, request.key)
  if (!tile) return
  scope.postMessage({
    type: "labels",
    id: request.id,
    labels: extractLabels(
      entry.compiled.symbols,
      tile,
      request.tile,
      request.zoom,
      measure,
    ),
    evicted: takeEvicted(),
  })
}

function fail(id: number, error: unknown) {
  scope.postMessage({
    type: "failed",
    id,
    message: error instanceof Error ? error.message : String(error),
    evicted: takeEvicted(),
  })
}

scope.onmessage = ({ data }) => {
  switch (data.type) {
    case "config":
      cacheSize = data.cacheSize
      return
    case "style":
      scope.postMessage(setStyle(data))
      return
    case "state": {
      const entry = styles.get(data.style)
      if (entry) replaceState(entry.state, data.state)
      return
    }
    case "drop":
      styles.delete(data.style)
      return
    case "load":
      // Every layer is indexed (cheaply): styles sharing the worker may read
      // different source layers, and edits may add one.
      remember(data.key, decodeTile(data.data))
      return
    case "render":
      try {
        render(data)
      } catch (error) {
        fail(data.id, error)
      }
      return
    case "labels":
      labels(data).catch((error: unknown) => fail(data.id, error))
  }
}
