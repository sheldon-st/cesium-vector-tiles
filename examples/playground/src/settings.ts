import {
  DEFAULT_LABEL_OPTIONS,
  type LabelOptions,
  MAPLIBRE_SCREEN_SPACE_ERROR,
} from "@artish-io/cesium-vector-tiles/options"

/** Everything the panel controls. Kept in the URL hash, so views can be shared. */
export interface Settings extends LabelOptions {
  /** A key of STYLES, or "custom". */
  style: string
  customStyleUrl: string
  mode: "2D" | "Columbus" | "3D"
  /** Swipe between CARTO raster tiles (left) and vector tiles (right). */
  compare: boolean
  /** Globe maximumScreenSpaceError, CSS px. */
  detail: number
  /** Device pixels per CSS pixel tiles are painted for; 0 = the screen's. */
  pixelRatio: number
  labels: boolean
  /** Label language (a `global-state` value); "" for local names. */
  lang: string
  /** Render at the device pixel ratio (sharp on 2× screens). */
  deviceResolution: boolean
  /** One device pixel per CSS pixel while the camera moves. */
  motionResolution: boolean
  /** Cesium's order-independent translucency; applies on reload. */
  oit: boolean
  fps: boolean
}

export const DEFAULTS: Readonly<Settings> = {
  style: "positron",
  customStyleUrl: "",
  mode: "2D",
  compare: false,
  detail: MAPLIBRE_SCREEN_SPACE_ERROR,
  pixelRatio: 0,
  labels: true,
  lang: "en",
  ...DEFAULT_LABEL_OPTIONS,
  deviceResolution: true,
  motionResolution: true,
  oit: false,
  fps: false,
}

/** Camera as longitude, latitude (degrees), height (m), heading, pitch (rad). */
export type CameraState = [number, number, number, number, number]

/** Reads settings and camera from `location.hash`; unknown keys are ignored. */
export function readHash(): { settings: Settings; camera?: CameraState } {
  const params = new URLSearchParams(location.hash.slice(1))
  const settings: Settings = { ...DEFAULTS }
  const target = settings as unknown as Record<string, unknown>
  for (const [key, fallback] of Object.entries(DEFAULTS)) {
    const raw = params.get(key)
    if (raw === null) continue
    if (typeof fallback === "number") {
      const value = Number(raw)
      if (Number.isFinite(value)) target[key] = value
    } else if (typeof fallback === "boolean") target[key] = raw === "1"
    else target[key] = raw
  }
  const camera = params.get("at")?.split(",").map(Number)
  return {
    settings,
    camera:
      camera?.length === 5 && camera.every(Number.isFinite)
        ? (camera as CameraState)
        : undefined,
  }
}

/** Writes non-default settings and the camera to the hash (no history entry). */
export function writeHash(settings: Settings, camera: CameraState): void {
  const params = new URLSearchParams()
  for (const [key, fallback] of Object.entries(DEFAULTS)) {
    const value = (settings as unknown as Record<string, unknown>)[key]
    if (value === fallback) continue
    params.set(
      key,
      typeof value === "boolean" ? (value ? "1" : "0") : String(value),
    )
  }
  const [lon, lat, height, heading, pitch] = camera
  params.set(
    "at",
    [
      lon.toFixed(5),
      lat.toFixed(5),
      Math.round(height),
      heading.toFixed(3),
      pitch.toFixed(3),
    ].join(","),
  )
  // Commas read better than %2C in a shared link.
  history.replaceState(null, "", `#${params.toString().replaceAll("%2C", ",")}`)
}
