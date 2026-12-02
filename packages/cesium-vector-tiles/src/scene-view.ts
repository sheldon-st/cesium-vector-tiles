import {
  Cartesian2,
  Cartesian3,
  Cartographic,
  Math as CesiumMath,
  Matrix4,
  PerspectiveFrustum,
  type Scene,
  SceneMode,
} from "cesium"
import type { BasemapView, LonLatBounds } from "./view.ts"

/** Mercator meters per CSS pixel at zoom 0 (256 px tiles, equator). */
const Z0_METERS_PER_PIXEL = 156543.03392804097
const MAX_ZOOM = 24
const WORLD: LonLatBounds = [-180, -90, 180, 90]

/** Point on the ellipsoid under a canvas position, as degrees. */
function pickDegrees(
  scene: Scene,
  x: number,
  y: number,
): { lon: number; lat: number } | undefined {
  const hit = scene.camera.pickEllipsoid(
    new Cartesian2(x, y),
    scene.globe.ellipsoid,
  )
  if (!hit) return undefined
  const carto = Cartographic.fromCartesian(hit, scene.globe.ellipsoid)
  return {
    lon: CesiumMath.toDegrees(carto.longitude),
    lat: CesiumMath.toDegrees(carto.latitude),
  }
}

/** Scene units per CSS pixel at `center` (degrees), and whether projected. */
function metersPerPixel(
  scene: Scene,
  center: { lon: number; lat: number } | undefined,
): number {
  const { camera, canvas } = scene
  if (scene.mode === SceneMode.SCENE2D) {
    const frustum = camera.frustum as unknown as { left: number; right: number }
    return (frustum.right - frustum.left) / Math.max(1, canvas.clientWidth)
  }
  let distance = camera.positionCartographic.height
  if (center) {
    const carto = Cartographic.fromDegrees(center.lon, center.lat)
    const ground =
      scene.mode === SceneMode.COLUMBUS_VIEW
        ? (() => {
            const p = scene.mapProjection.project(carto)
            return new Cartesian3(p.x, p.y, 0)
          })()
        : Cartographic.toCartesian(carto, scene.globe.ellipsoid)
    const eye =
      scene.mode === SceneMode.COLUMBUS_VIEW
        ? camera.position
        : camera.positionWC
    distance = Cartesian3.distance(eye, ground)
  }
  const fovy =
    camera.frustum instanceof PerspectiveFrustum && camera.frustum.fovy
      ? camera.frustum.fovy
      : CesiumMath.PI_OVER_THREE
  return (2 * distance * Math.tan(fovy / 2)) / Math.max(1, canvas.clientHeight)
}

function zoomOf(scene: Scene): number | undefined {
  const { canvas } = scene
  if (canvas.clientWidth === 0 || scene.mode === SceneMode.MORPHING)
    return undefined
  const center = pickDegrees(
    scene,
    canvas.clientWidth / 2,
    canvas.clientHeight / 2,
  )
  const mpp = metersPerPixel(scene, center)
  if (!(mpp > 0)) return MAX_ZOOM
  const projected = scene.mode !== SceneMode.SCENE3D
  const lat = center?.lat ?? 0
  const scale = projected ? 1 : Math.cos(CesiumMath.toRadians(lat))
  return Math.min(
    MAX_ZOOM,
    Math.max(0, Math.log2((Z0_METERS_PER_PIXEL * scale) / mpp)),
  )
}

/** Camera tilt from straight down past which labels favour the near ground. */
const TILTED = CesiumMath.toRadians(20)

/**
 * Where label tiles should centre: in a tilted 3D or Columbus view, the
 * ground three quarters down the canvas (near the camera, where labels are
 * read first); otherwise undefined (the centre of the bounds).
 */
function focusOf(scene: Scene): { lon: number; lat: number } | undefined {
  if (scene.mode === SceneMode.SCENE2D || scene.mode === SceneMode.MORPHING)
    return undefined
  if (scene.camera.pitch < -CesiumMath.PI_OVER_TWO + TILTED) return undefined
  const { canvas } = scene
  return pickDegrees(scene, canvas.clientWidth / 2, canvas.clientHeight * 0.75)
}

/** The view's bounds from points along the canvas edges. */
function boundsOf(scene: Scene): LonLatBounds | null {
  const { canvas } = scene
  const w = canvas.clientWidth
  const h = canvas.clientHeight
  if (w === 0 || h === 0) return null
  if (scene.mode === SceneMode.MORPHING) return WORLD
  const points: { lon: number; lat: number }[] = []
  const steps = 4
  for (let i = 0; i <= steps; i++)
    for (const [x, y] of [
      [(w * i) / steps, 0],
      [(w * i) / steps, h],
      [0, (h * i) / steps],
      [w, (h * i) / steps],
    ]) {
      const hit = pickDegrees(scene, x, y)
      // An edge in the sky (3D, zoomed out): fall back to Cesium's estimate.
      if (!hit) return viewRectangle(scene)
      points.push(hit)
    }
  const lats = points.map((p) => p.lat)
  const lons = points.map((p) => p.lon)
  const south = Math.min(...lats)
  const north = Math.max(...lats)
  const west = Math.min(...lons)
  const east = Math.max(...lons)
  // Across the antimeridian: west is the smallest positive longitude and
  // east the largest negative one.
  const positive = lons.filter((lon) => lon >= 0)
  const negative = lons.filter((lon) => lon < 0)
  if (
    east - west > 180 &&
    positive.length > 0 &&
    negative.length > 0 &&
    Math.min(...positive) - Math.max(...negative) > 180
  )
    return [Math.min(...positive), south, Math.max(...negative), north]
  return [west, south, east, north]
}

function viewRectangle(scene: Scene): LonLatBounds {
  const rect = scene.camera.computeViewRectangle(scene.globe.ellipsoid)
  if (!rect) return WORLD
  return [
    CesiumMath.toDegrees(rect.west),
    CesiumMath.toDegrees(rect.south),
    CesiumMath.toDegrees(rect.east),
    CesiumMath.toDegrees(rect.north),
  ]
}

/**
 * How labels see a Cesium scene. Zoom is the Web Mercator zoom at the centre
 * of the canvas;
 * changes are detected every rendered frame, so it doesn't depend on
 * `camera.percentageChanged`.
 */
export function sceneView(scene: Scene): BasemapView {
  return {
    scene,
    zoom: () => zoomOf(scene),
    bounds: () => boundsOf(scene),
    focus: () => focusOf(scene),
    onChange(callback) {
      const last = new Matrix4()
      const removeRender = scene.postRender.addEventListener(() => {
        if (Matrix4.equalsEpsilon(last, scene.camera.viewMatrix, 1e-9)) return
        Matrix4.clone(scene.camera.viewMatrix, last)
        callback()
      })
      const removeMorph = scene.morphComplete.addEventListener(callback)
      return () => {
        removeRender()
        removeMorph()
      }
    },
    onMoveEnd(callback) {
      const removeEnd = scene.camera.moveEnd.addEventListener(callback)
      const removeMorph = scene.morphComplete.addEventListener(callback)
      return () => {
        removeEnd()
        removeMorph()
      }
    },
  }
}
