import type { MapEngine } from "@workspace/geo-core"
import type {
  LabelCandidate,
  TextAnchor,
  TileId,
} from "@workspace/geo-vector-tiles"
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
  type Box,
  CollisionGrid,
  RepeatGuard,
  ThrottledPass,
} from "./declutter.ts"
import { makeHorizonTest } from "./labels.ts"
import {
  LineLabelGlyphs,
  type LineLabelPlacement,
  perpendicular,
} from "./line-label-glyphs.ts"
import { placeAlongLine, type ScreenPoint } from "./line-placement.ts"

/** Label candidates of one source tile at a camera zoom (MapLibre zoom). */
export type LabelSource = (
  tile: TileId,
  zoom: number,
) => Promise<LabelCandidate[]> | undefined

/** Most labels alive at once. */
const MAX_LABELS = 600
/** Re-run the collision pass at most this often while the camera moves. */
const PASS_THROTTLE_MS = 120
/** Most source tiles read per view (a tilted 3D view can span many). */
const MAX_TILES = 24

interface Placed extends LabelCandidate {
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

/**
 * Source tiles (at `z`) covering a view, nearest the centre first, at most
 * `MAX_TILES`.
 * @internal Exported for tests.
 */
export function tilesInView(
  bounds: [number, number, number, number],
  z: number,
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
  const reach = Math.ceil(Math.sqrt(MAX_TILES))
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
  return tiles.slice(0, MAX_TILES).map(({ z, x, y }) => ({ z, x, y }))
}

/**
 * The basemap's place names, as screen-space Cesium labels, and its road and
 * river names, as glyphs laid along their lines: crisp at any tile scale,
 * never cut at tile edges. Candidates come from the vector
 * tiles in view (fetched when the camera stops); a throttled collision pass
 * picks winners in MapLibre's order: higher style layers first, then
 * `symbol-sort-key`, then feature order. Labels draw beneath data layers.
 */
export class BasemapLabels {
  private readonly engine: MapEngine
  private readonly source: LabelSource
  private readonly maxZoom: number
  private readonly collection: LabelCollection
  private readonly live = new Map<string, Label>()
  private readonly glyphs: LineLabelGlyphs
  private candidates: Placed[] = []
  private visible = false
  private request = 0
  private readonly throttle = new ThrottledPass(
    () => this.pass(),
    PASS_THROTTLE_MS,
  )
  private readonly offCamera: () => void
  private readonly offMoveEnd: () => void
  private destroyed = false

  constructor(engine: MapEngine, source: LabelSource, maxZoom: number) {
    this.engine = engine
    this.source = source
    this.maxZoom = maxZoom
    const { scene } = engine.viewer
    this.collection = new LabelCollection({ scene })
    this.collection.show = false
    scene.primitives.add(this.collection)
    // Beneath every data layer's primitives.
    scene.primitives.lowerToBottom(this.collection)
    this.glyphs = new LineLabelGlyphs(scene)
    this.offCamera = engine.onCameraChange(() => this.schedule())
    this.offMoveEnd = engine.onMoveEnd(() => void this.refresh())
  }

  setVisible(visible: boolean): void {
    if (this.visible === visible) return
    this.visible = visible
    this.collection.show = visible
    this.glyphs.show = visible
    if (visible) void this.refresh()
    this.engine.requestRender()
  }

  /** Fetches candidates for the current view, then places them. */
  async refresh(): Promise<void> {
    if (this.destroyed || !this.visible) return
    const appZoom = this.engine.getZoom()
    const bounds = this.engine.getViewBounds({ wrapLongitude: true })
    if (appZoom === undefined || !bounds) return
    // The app's zoom counts 256 px tiles; MapLibre styles count 512 px ones.
    const zoom = appZoom - 1
    const z = Math.max(0, Math.min(this.maxZoom, Math.floor(zoom)))
    const token = ++this.request
    const lists = await Promise.all(
      tilesInView(bounds, z).map(
        (tile) =>
          this.source(tile, zoom)?.catch((error: unknown) => {
            console.warn("Basemap labels failed for a tile", error)
            return []
          }) ?? [],
      ),
    )
    if (this.destroyed || token !== this.request) return
    const placed: Placed[] = []
    lists.forEach((list, tileIndex) => {
      for (const candidate of list) {
        const [horizontal, vertical] =
          ORIGINS[candidate.anchor] ?? ORIGINS.center
        placed.push({
          ...candidate,
          // Ties across tiles keep tile order (nearest the centre first).
          order: tileIndex * 1e6 + candidate.order,
          position: Cartesian3.fromDegrees(candidate.lon, candidate.lat),
          path: candidate.line && pathPositions(candidate.line.path),
          horizontal,
          vertical,
        })
      }
    })
    placed.sort(
      (a, b) => b.layer - a.layer || a.sortKey - b.sortKey || a.order - b.order,
    )
    this.candidates = placed
    this.throttle.run()
  }

  private schedule(): void {
    if (!this.destroyed && this.visible) this.throttle.schedule()
  }

  /** Picks the labels that fit on screen right now, and reconciles. */
  private pass(): void {
    if (this.destroyed || !this.visible) return
    const { viewer } = this.engine
    if (viewer.isDestroyed()) return
    const { scene, camera } = viewer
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
    for (const c of this.candidates) {
      if (winners.size + lines.size >= MAX_LABELS) break
      if (winners.has(c.key) || lines.has(c.key) || hidden?.(c.position))
        continue
      placeCandidate(c, state)
    }
    this.reconcile(winners)
    this.glyphs.reconcile(lines)
    this.engine.requestRender()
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
    this.throttle.cancel()
    this.offCamera()
    this.offMoveEnd()
    this.live.clear()
    const { viewer } = this.engine
    if (!viewer.isDestroyed()) this.glyphs.destroy(viewer.scene)
    if (
      !viewer.isDestroyed() &&
      viewer.scene.primitives.contains(this.collection)
    )
      viewer.scene.primitives.remove(this.collection)
  }
}
