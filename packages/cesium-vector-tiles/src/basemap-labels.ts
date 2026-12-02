import {
  Cartesian2,
  Cartesian3,
  Color,
  HorizontalOrigin,
  type Label,
  LabelCollection,
  LabelStyle,
  type Scene,
  SceneMode,
  VerticalOrigin,
} from "cesium"
import {
  type LabelCandidate,
  type TextAnchor,
  type TileId,
  tileKey,
} from "./core/index.ts"
import {
  type Box,
  CollisionGrid,
  makeHorizonTest,
  RepeatGuard,
  ThrottledPass,
} from "./declutter.ts"
import {
  LineLabelGlyphs,
  type LineLabelPlacement,
  perpendicular,
} from "./line-label-glyphs.ts"
import { placeAlongLine, type ScreenPoint } from "./line-placement.ts"
import { type BasemapLabelOptions, DEFAULT_VECTOR_OPTIONS } from "./options.ts"
import type { BasemapView, LonLatBounds } from "./view.ts"

/** Label candidates of one source tile at a camera zoom (MapLibre zoom). */
export type LabelSource = (
  tile: TileId,
  zoom: number,
) => Promise<LabelCandidate[]> | undefined

/** Source tiles read for a view without margin (a tilted 3D view spans many). */
const BASE_TILES = 24
/** Most source tiles read for a view with its margin. */
const MAX_TILES = 64
/** Candidates are cached per this zoom step (MapLibre zoom). */
const ZOOM_STEP = 0.25
/** Tile × zoom-step candidate lists kept. */
const CACHE_SIZE = 256

interface Placed extends LabelCandidate {
  /** The source tile it came from (ranks ties: nearest the view's centre). */
  tile: string
  position: Cartesian3
  /** A line label's line as globe positions. */
  path?: Cartesian3[]
  horizontal: HorizontalOrigin
  vertical: VerticalOrigin
}

const ORIGINS: Record<TextAnchor, [HorizontalOrigin, VerticalOrigin]> = {
  center: [HorizontalOrigin.CENTER, VerticalOrigin.CENTER],
  left: [HorizontalOrigin.LEFT, VerticalOrigin.CENTER],
  right: [HorizontalOrigin.RIGHT, VerticalOrigin.CENTER],
  top: [HorizontalOrigin.CENTER, VerticalOrigin.TOP],
  bottom: [HorizontalOrigin.CENTER, VerticalOrigin.BOTTOM],
  "top-left": [HorizontalOrigin.LEFT, VerticalOrigin.TOP],
  "top-right": [HorizontalOrigin.RIGHT, VerticalOrigin.TOP],
  "bottom-left": [HorizontalOrigin.LEFT, VerticalOrigin.BOTTOM],
  "bottom-right": [HorizontalOrigin.RIGHT, VerticalOrigin.BOTTOM],
}

/** Fraction of the box left/above of the anchor for an origin. */
function originShift(origin: HorizontalOrigin | VerticalOrigin): number {
  if (origin === HorizontalOrigin.CENTER || origin === VerticalOrigin.CENTER)
    return 0.5
  if (origin === HorizontalOrigin.RIGHT || origin === VerticalOrigin.BOTTOM)
    return 1
  return 0
}

/** A label's box on screen (x, y, width, height), halo and padding included. */
function screenBox(
  c: Placed,
  anchor: Cartesian2,
): [number, number, number, number] {
  const w = c.width + 2 * (c.haloWidth + c.padding)
  const h = c.height + 2 * (c.haloWidth + c.padding)
  return [
    anchor.x + c.offsetX - originShift(c.horizontal) * w,
    anchor.y + c.offsetY - originShift(c.vertical) * h,
    w,
    h,
  ]
}

function pathPositions(path: readonly number[]): Cartesian3[] {
  const positions: Cartesian3[] = []
  for (let i = 0; i < path.length; i += 2)
    positions.push(Cartesian3.fromDegrees(path[i], path[i + 1]))
  return positions
}

const scratchScreen = new Cartesian2()

/** Claims a point label's box at `anchor` when it is on screen and free. */
function placePoint(
  c: Placed,
  anchor: Cartesian2,
  scene: Scene,
  grid: CollisionGrid,
): boolean {
  const [x, y, w, h] = screenBox(c, anchor)
  const { clientWidth, clientHeight } = scene.canvas
  if (x + w < 0 || y + h < 0 || x > clientWidth || y > clientHeight)
    return false
  return grid.place(x, y, w, h, c)
}

/** CSS px a line label's middle glyph may sit from its anchor. */
const LINE_ANCHOR_SLACK = 64

function offCanvas(point: Cartesian2, scene: Scene, slack: number): boolean {
  const { clientWidth, clientHeight } = scene.canvas
  return (
    point.x < -slack ||
    point.y < -slack ||
    point.x > clientWidth + slack ||
    point.y > clientHeight + slack
  )
}

/** What one collision pass has placed so far. */
interface PassState {
  scene: Scene
  grid: CollisionGrid
  repeats: RepeatGuard
  points: Map<string, Placed>
  lines: Map<string, LineLabelPlacement>
}

/** Places `c` if it fits, recording it in `state`. */
function placeCandidate(c: Placed, state: PassState): void {
  const { scene, grid, repeats } = state
  const anchor = scene.cartesianToCanvasCoordinates(c.position, scratchScreen)
  if (!anchor) return
  if (c.line) {
    // The path is centred on the anchor, so a label whose anchor is off
    // screen can't show: skip it before projecting every vertex of its path.
    if (offCanvas(anchor, scene, LINE_ANCHOR_SLACK)) return
    // One name per symbol-spacing, however many features carry it.
    if (repeats.near(c.text, anchor.x, anchor.y, c.line.spacing)) return
    const placed = placeLine(c, scene, grid)
    if (!placed) return
    state.lines.set(c.key, placed)
  } else {
    if (!placePoint(c, anchor, scene, grid)) return
    state.points.set(c.key, c)
  }
  repeats.add(c.text, anchor.x, anchor.y)
}

/**
 * Lays a line label's glyphs along its line on screen and claims their boxes,
 * or returns null when the line is off screen, too short, too bent, or the
 * glyphs collide with labels placed before it.
 */
function placeLine(
  c: Placed,
  scene: Scene,
  grid: CollisionGrid,
): LineLabelPlacement | null {
  const { line, path } = c
  if (!line || !path) return null
  const points: ScreenPoint[] = []
  const screen = new Cartesian2()
  for (const position of path) {
    if (!scene.cartesianToCanvasCoordinates(position, screen)) return null
    points.push({ x: screen.x, y: screen.y })
  }
  const glyphs = placeAlongLine(points, line.advances, line.maxAngle)
  const middle = glyphs?.[glyphs.length >> 1]
  const { clientWidth, clientHeight } = scene.canvas
  if (
    !glyphs ||
    !middle ||
    middle.x < 0 ||
    middle.y < 0 ||
    middle.x > clientWidth ||
    middle.y > clientHeight
  )
    return null
  const side = c.height + 2 * (c.haloWidth + c.padding)
  const boxes: Box[] = glyphs.map((g) => {
    const [ox, oy] = perpendicular(g.angle, c.offsetY)
    return [g.x + ox - side / 2, g.y + oy - side / 2, side, side]
  })
  if (!grid.placeAll(boxes, c)) return null
  return { style: c, line, glyphs }
}

/** `bounds` grown by `margin` of its size on every side. */
function grow(bounds: LonLatBounds, margin: number): LonLatBounds {
  const [west, south, east0, north] = bounds
  const east = east0 < west ? east0 + 360 : east0
  const dx = (east - west) * margin
  const dy = (north - south) * margin
  return [
    west - dx,
    Math.max(-85.0511, south - dy),
    east + dx,
    Math.min(85.0511, north + dy),
  ]
}

function toPlaced(candidate: LabelCandidate, tile: string): Placed {
  const [horizontal, vertical] = ORIGINS[candidate.anchor] ?? ORIGINS.center
  return {
    ...candidate,
    tile,
    position: Cartesian3.fromDegrees(candidate.lon, candidate.lat),
    path: candidate.line && pathPositions(candidate.line.path),
    horizontal,
    vertical,
  }
}

/**
 * Source tiles (at `z`) covering a view, nearest the centre first, at most
 * `maxTiles`.
 * @internal Exported for tests.
 */
export function tilesInView(
  bounds: LonLatBounds,
  z: number,
  maxTiles = BASE_TILES,
): TileId[] {
  const [west, south, east0, north] = bounds
  const east = east0 < west ? east0 + 360 : east0
  const n = 2 ** z
  const tx = (lon: number) => Math.floor(((lon + 180) / 360) * n)
  const ty = (lat: number) => {
    const clamped = Math.max(-85.0511, Math.min(85.0511, lat))
    const r = (clamped * Math.PI) / 180
    const y = (1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2
    return Math.min(n - 1, Math.max(0, Math.floor(y * n)))
  }
  const x0 = tx(west)
  const x1 = tx(east)
  const y0 = ty(north)
  const y1 = ty(south)
  const cx = (x0 + x1) / 2
  const cy = (y0 + y1) / 2
  // Only a window around the centre can make the cut, so a whole-world view
  // never enumerates millions of tiles.
  const reach = Math.ceil(Math.sqrt(maxTiles))
  const xFrom = Math.max(x0, Math.floor(cx) - reach)
  const xTo = Math.min(x1, Math.ceil(cx) + reach, xFrom + n - 1)
  const yFrom = Math.max(y0, Math.floor(cy) - reach)
  const yTo = Math.min(y1, Math.ceil(cy) + reach)
  const tiles: (TileId & { d: number })[] = []
  for (let x = xFrom; x <= xTo; x++)
    for (let y = yFrom; y <= yTo; y++)
      tiles.push({
        z,
        x: ((x % n) + n) % n,
        y,
        d: (x - cx) ** 2 + (y - cy) ** 2,
      })
  tiles.sort((a, b) => a.d - b.d)
  return tiles.slice(0, maxTiles).map(({ z, x, y }) => ({ z, x, y }))
}

/**
 * The basemap's place names, as screen-space Cesium labels, and its road and
 * river names, as glyphs laid along their lines: crisp at any tile scale,
 * never cut at tile edges. Candidates come from the vector tiles in view and
 * a margin around it (cached per tile and zoom step; fetched while the camera
 * moves, throttled, or when it stops, per the options); a throttled collision pass
 * picks winners in MapLibre's order: higher style layers first, then
 * `symbol-sort-key`, then feature order. Labels draw beneath data layers.
 */
export class BasemapLabels {
  private readonly view: BasemapView
  private readonly source: LabelSource
  private readonly maxZoom: number
  private readonly collection: LabelCollection
  private readonly live = new Map<string, Label>()
  private readonly glyphs: LineLabelGlyphs
  private candidates: Placed[] = []
  private visible = false
  private request = 0
  private applied = 0
  private options: BasemapLabelOptions
  /** Candidates per source tile and zoom step, converted once. */
  private readonly cache = new Map<string, Promise<Placed[]>>()
  private readonly placement: ThrottledPass
  private readonly fetching: ThrottledPass
  private readonly offCamera: () => void
  private readonly offMoveEnd: () => void
  private destroyed = false

  constructor(
    view: BasemapView,
    source: LabelSource,
    maxZoom: number,
    options: BasemapLabelOptions = DEFAULT_VECTOR_OPTIONS.labels,
  ) {
    this.view = view
    this.source = source
    this.maxZoom = maxZoom
    this.options = options
    this.placement = new ThrottledPass(
      () => this.pass(),
      options.placementInterval,
    )
    this.fetching = new ThrottledPass(
      () => void this.refresh(),
      options.updateInterval,
    )
    const { scene } = view
    this.collection = new LabelCollection({ scene })
    this.collection.show = false
    scene.primitives.add(this.collection)
    // Beneath every data layer's primitives.
    scene.primitives.lowerToBottom(this.collection)
    this.glyphs = new LineLabelGlyphs(scene)
    this.offCamera = view.onChange(() => this.schedule())
    this.offMoveEnd = view.onMoveEnd(() => void this.refresh())
  }

  setVisible(visible: boolean): void {
    if (this.visible === visible) return
    this.visible = visible
    this.collection.show = visible
    this.glyphs.show = visible
    if (visible) void this.refresh()
    this.view.scene.requestRender()
  }

  /** Applies new options; takes effect on the next pass. */
  configure(options: BasemapLabelOptions): void {
    const previous = this.options
    this.options = options
    this.placement.interval = options.placementInterval
    this.fetching.interval = options.updateInterval
    if (!this.visible) return
    if (options.preloadMargin !== previous.preloadMargin) void this.refresh()
    else this.placement.run()
  }

  /** Fetches candidates for the view and its margin, then places them. */
  async refresh(): Promise<void> {
    if (this.destroyed || !this.visible) return
    const appZoom = this.view.zoom()
    const bounds = this.view.bounds()
    if (appZoom === undefined || !bounds) return
    // The app's zoom counts 256 px tiles; MapLibre styles count 512 px ones.
    const zoom = Math.round((appZoom - 1) / ZOOM_STEP) * ZOOM_STEP
    const z = Math.max(0, Math.min(this.maxZoom, Math.floor(zoom)))
    const margin = this.options.preloadMargin
    const maxTiles = Math.min(
      MAX_TILES,
      Math.ceil(BASE_TILES * (1 + 2 * margin) ** 2),
    )
    const tiles = tilesInView(grow(bounds, margin), z, maxTiles)
    const token = ++this.request
    const lists = await Promise.all(tiles.map((t) => this.tileLabels(t, zoom)))
    // Apply unless a newer refresh already has. Waiting for the newest one
    // would show nothing while a pan outruns the workers.
    if (this.destroyed || token < this.applied) return
    this.applied = token
    // Ties across tiles keep tile order: nearest the view's centre first.
    const rank = new Map(tiles.map((tile, i) => [tileKey(tile), i]))
    const tileRank = (c: Placed) => rank.get(c.tile) ?? 0
    this.candidates = lists
      .flat()
      .sort(
        (a, b) =>
          b.layer - a.layer ||
          a.sortKey - b.sortKey ||
          tileRank(a) - tileRank(b) ||
          a.order - b.order,
      )
    this.placement.run()
  }

  /** A tile's candidates at a zoom step, from the cache or the workers. */
  private tileLabels(tile: TileId, zoom: number): Promise<Placed[]> {
    const id = tileKey(tile)
    const key = `${id}@${zoom}`
    const cached = this.cache.get(key)
    if (cached) {
      this.cache.delete(key)
      this.cache.set(key, cached)
      return cached
    }
    const pending = this.source(tile, zoom)
    // The workers are busy: no labels from this tile until the next refresh.
    if (!pending) return Promise.resolve([])
    const placed = pending.then(
      (list) => list.map((c) => toPlaced(c, id)),
      (error: unknown) => {
        console.warn("Basemap labels failed for a tile", error)
        this.cache.delete(key)
        return []
      },
    )
    this.cache.set(key, placed)
    while (this.cache.size > CACHE_SIZE) {
      const oldest = this.cache.keys().next().value
      if (oldest === undefined) break
      this.cache.delete(oldest)
    }
    return placed
  }

  private schedule(): void {
    if (this.destroyed || !this.visible) return
    this.placement.schedule()
    if (this.options.updateWhileMoving) this.fetching.schedule()
  }

  /** Picks the labels that fit on screen right now, and reconciles. */
  private pass(): void {
    if (this.destroyed || !this.visible) return
    const { scene } = this.view
    if (scene.isDestroyed()) return
    const { camera } = scene
    if (scene.mode === SceneMode.MORPHING) return
    const grid = new CollisionGrid(
      scene.canvas.clientWidth,
      scene.canvas.clientHeight,
    )
    const hidden =
      scene.mode === SceneMode.SCENE3D
        ? makeHorizonTest(scene.globe.ellipsoid, camera.positionWC)
        : null
    const state: PassState = {
      scene,
      grid,
      repeats: new RepeatGuard(),
      points: new Map(),
      lines: new Map(),
    }
    const { points: winners, lines } = state
    const { maxLabels, lineLabels } = this.options
    for (const c of this.candidates) {
      if (winners.size + lines.size >= maxLabels) break
      if ((c.line && !lineLabels) || hidden?.(c.position)) continue
      if (winners.has(c.key) || lines.has(c.key)) continue
      placeCandidate(c, state)
    }
    this.reconcile(winners)
    this.glyphs.reconcile(lines)
    this.view.scene.requestRender()
  }

  private reconcile(winners: Map<string, Placed>): void {
    for (const [key, label] of this.live)
      if (!winners.has(key)) {
        this.collection.remove(label)
        this.live.delete(key)
      }
    for (const [key, c] of winners) {
      const label = this.live.get(key)
      if (label) {
        // text-size can follow zoom; the text, colours and anchor are keyed.
        if (label.font !== c.font) {
          label.font = c.font
          label.pixelOffset = new Cartesian2(c.offsetX, c.offsetY)
        }
        continue
      }
      this.live.set(
        key,
        this.collection.add({
          position: c.position,
          text: c.text,
          font: c.font,
          fillColor: Color.fromCssColorString(c.color),
          outlineColor: c.haloColor
            ? Color.fromCssColorString(c.haloColor)
            : Color.TRANSPARENT,
          outlineWidth: c.haloWidth,
          style: c.haloColor ? LabelStyle.FILL_AND_OUTLINE : LabelStyle.FILL,
          horizontalOrigin: c.horizontal,
          verticalOrigin: c.vertical,
          pixelOffset: new Cartesian2(c.offsetX, c.offsetY),
          disableDepthTestDistance: Number.POSITIVE_INFINITY,
        }),
      )
    }
  }

  destroy(): void {
    if (this.destroyed) return
    this.destroyed = true
    this.placement.cancel()
    this.fetching.cancel()
    this.cache.clear()
    this.offCamera()
    this.offMoveEnd()
    this.live.clear()
    const { scene } = this.view
    if (!scene.isDestroyed()) this.glyphs.destroy(scene)
    if (!scene.isDestroyed() && scene.primitives.contains(this.collection))
      scene.primitives.remove(this.collection)
  }
}
