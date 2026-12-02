import "cesium/Build/Cesium/Widgets/widgets.css"
import "./app.css"
import {
  createVectorBasemap,
  sceneView,
  type VectorBasemap,
} from "@workspace/cesium-vector-tiles"
import {
  Cartesian3,
  Math as CesiumMath,
  CesiumWidget,
  ImageryLayer,
  type ImageryProvider,
  SceneMode,
  SplitDirection,
  UrlTemplateImageryProvider,
  WebMercatorProjection,
} from "cesium"
import GUI from "lil-gui"
import { installMotionResolution } from "./motion-resolution.ts"
import {
  CREDIT,
  HAS_CARTO_KEY,
  PLACES,
  STYLES,
  withCartoKey,
} from "./presets.ts"
import {
  type CameraState,
  DEFAULTS,
  readHash,
  type Settings,
  writeHash,
} from "./settings.ts"

const MODES = {
  "2D": SceneMode.SCENE2D,
  Columbus: SceneMode.COLUMBUS_VIEW,
  "3D": SceneMode.SCENE3D,
} as const

function element(id: string): HTMLElement {
  const found = document.getElementById(id)
  if (!found) throw new Error(`#${id} is missing from index.html`)
  return found
}

const initial = readHash()
const settings: Settings = initial.settings

const widget = new CesiumWidget(element("map"), {
  baseLayer: false,
  // Web maps are Web Mercator; draw 2D and Columbus view in it too.
  mapProjection: new WebMercatorProjection(),
  sceneMode: MODES[settings.mode],
  // Render only when something changes: tiles, labels or the camera.
  requestRenderMode: true,
  maximumRenderTimeChange: Number.POSITIVE_INFINITY,
  // Device pixels when settings.deviceResolution (set below); Cesium's
  // default renders at CSS pixels, which is soft on high-density screens.
  useBrowserRecommendedResolution: false,
  // The same renderer setup as OpenGeo's map: no star field, and no
  // order-independent translucency, whose extra passes every translucent
  // label glyph would pay for each frame.
  skyBox: false,
  orderIndependentTranslucency: settings.oit,
})
const { scene } = widget
if (scene.sun) scene.sun.show = false
if (scene.moon) scene.moon.show = false
// FXAA softens line work and label edges.
scene.postProcessStages.fxaa.enabled = false
installMotionResolution(widget, () => settings.motionResolution)
const view = sceneView(scene)
// Cesium starts the swipe at the left edge; start in the middle.
scene.splitPosition = 0.5

// ── Camera ──────────────────────────────────────────────────────────────────

function cameraState(): CameraState {
  const { camera } = scene
  const carto = camera.positionCartographic
  // In 2D the zoom is the frustum width, which setView reads from the height.
  const frustum = camera.frustum as unknown as { left?: number; right?: number }
  const height =
    scene.mode === SceneMode.SCENE2D && frustum.right !== undefined
      ? frustum.right - (frustum.left ?? -frustum.right)
      : carto.height
  return [
    CesiumMath.toDegrees(carto.longitude),
    CesiumMath.toDegrees(carto.latitude),
    height,
    // Cesium reports north as 2π about as often as 0.
    camera.heading % (2 * Math.PI) > 2 * Math.PI - 1e-6
      ? 0
      : camera.heading % (2 * Math.PI),
    camera.pitch,
  ]
}

function setCamera([lon, lat, height, heading, pitch]: CameraState): void {
  scene.camera.setView({
    destination: Cartesian3.fromDegrees(lon, lat, height),
    orientation: { heading, pitch, roll: 0 },
  })
}

function morph(mode: Settings["mode"]): void {
  if (mode === "2D") scene.morphTo2D(0.8)
  else if (mode === "Columbus") scene.morphToColumbusView(0.8)
  else scene.morphTo3D(0.8)
}

function flyTo([lon, lat, height]: [number, number, number]): void {
  scene.camera.flyTo({
    destination: Cartesian3.fromDegrees(lon, lat, height),
    duration: 2,
  })
}

setCamera(initial.camera ?? [...PLACES.London, 0, -Math.PI / 2])
const saveHash = () => writeHash(settings, cameraState())
scene.camera.moveEnd.addEventListener(saveHash)

// ── Basemap ─────────────────────────────────────────────────────────────────

const status = element("status")
function showStatus(message: string, error = false): void {
  status.textContent = message
  status.classList.toggle("error", error)
  status.hidden = !message
}

let basemap: (ImageryProvider & VectorBasemap) | undefined
let vectorLayer: ImageryLayer | undefined
let rasterLayer: ImageryLayer | undefined
let buildToken = 0

function styleUrl(): string {
  return settings.style === "custom"
    ? settings.customStyleUrl.trim()
    : (STYLES[settings.style] ?? STYLES.positron).styleUrl
}

/** (Re)builds the vector basemap: style and tile sharpness are fixed per provider. */
async function rebuild(): Promise<void> {
  const url = styleUrl()
  if (!url) {
    showStatus("Enter a MapLibre style URL with one vector source.", true)
    return
  }
  const token = ++buildToken
  showStatus("Loading style…")
  let next: ImageryProvider & VectorBasemap
  try {
    next = await createVectorBasemap({
      styleUrl: url,
      credit: settings.style === "custom" ? "" : CREDIT,
      transformUrl: withCartoKey,
      sharpness: settings.sharpness,
    })
  } catch (error) {
    if (token === buildToken)
      showStatus(`Couldn't load the style: ${String(error)}`, true)
    return
  }
  if (token !== buildToken || widget.isDestroyed()) {
    next.destroy()
    return
  }
  if (vectorLayer) scene.imageryLayers.remove(vectorLayer, true)
  basemap?.destroy()
  basemap = next
  vectorLayer = scene.imageryLayers.addImageryProvider(next)
  showStatus("")
  applyLabels()
  applyCompare()
}

function applyLabels(): void {
  basemap?.showLabels(view, settings.labels, settings)
}

function applyResolution(): void {
  widget.resolutionScale = settings.deviceResolution
    ? 1
    : 1 / (devicePixelRatio || 1)
  scene.requestRender()
}

function applyDetail(): void {
  scene.globe.maximumScreenSpaceError = settings.detail
  scene.requestRender()
}

// ── Compare (swipe) ─────────────────────────────────────────────────────────

const divider = element("divider")

function applyCompare(): void {
  const preset = STYLES[settings.style]
  const on = settings.compare && Boolean(preset)
  if (rasterLayer) {
    scene.imageryLayers.remove(rasterLayer, true)
    rasterLayer = undefined
  }
  if (on && preset) {
    rasterLayer = new ImageryLayer(
      new UrlTemplateImageryProvider({
        url: withCartoKey(preset.raster),
        subdomains: ["a", "b", "c", "d"],
        credit: CREDIT,
        // @2x tiles drawn as OpenGeo draws its raster basemaps.
        tileWidth: 512,
        tileHeight: 512,
        maximumLevel: 20,
      }),
      { splitDirection: SplitDirection.LEFT },
    )
    scene.imageryLayers.add(rasterLayer, 0)
  }
  if (vectorLayer)
    vectorLayer.splitDirection = on ? SplitDirection.RIGHT : SplitDirection.NONE
  divider.hidden = !on
  divider.style.left = `${scene.splitPosition * 100}%`
  scene.requestRender()
}

divider.addEventListener("pointerdown", (down) => {
  divider.setPointerCapture(down.pointerId)
  const move = (event: PointerEvent) => {
    const fraction = Math.min(0.95, Math.max(0.05, event.clientX / innerWidth))
    scene.splitPosition = fraction
    divider.style.left = `${fraction * 100}%`
    scene.requestRender()
  }
  divider.addEventListener("pointermove", move)
  divider.addEventListener(
    "pointerup",
    () => divider.removeEventListener("pointermove", move),
    { once: true },
  )
})

// ── Panel ───────────────────────────────────────────────────────────────────

const gui = new GUI({ title: "cesium-vector-tiles" })
gui.onFinishChange(saveHash)

const styleFolder = gui.addFolder("Basemap")
const styleNames = Object.fromEntries(
  Object.entries(STYLES).map(([id, preset]) => [preset.label, id]),
)
styleFolder
  .add(settings, "style", { ...styleNames, "Custom URL": "custom" })
  .name("Style")
  .onChange(() => {
    customUrl.show(settings.style === "custom")
    void rebuild()
  })
const customUrl = styleFolder
  .add(settings, "customStyleUrl")
  .name("Style URL")
  .onFinishChange(() => void rebuild())
  .show(settings.style === "custom")
styleFolder
  .add(settings, "compare")
  .name(HAS_CARTO_KEY ? "Swipe vs raster" : "Swipe vs raster (needs key)")
  .onChange(applyCompare)

const tileFolder = gui.addFolder("Tiles")
tileFolder
  .add(settings, "detail", 0.35, 2, 0.05)
  .name("Screen-space error")
  .onChange(applyDetail)
tileFolder
  .add(settings, "sharpness", { Auto: "auto", "1×": "standard", "2×": "high" })
  .name("Sharpness")
  .onChange(() => void rebuild())

const labelFolder = gui.addFolder("Labels")
labelFolder.add(settings, "labels").name("Show").onChange(applyLabels)
labelFolder
  .add(settings, "lineLabels")
  .name("Street & river names")
  .onChange(applyLabels)
labelFolder
  .add(settings, "updateWhileMoving")
  .name("Update while moving")
  .onChange(applyLabels)
labelFolder
  .add(settings, "updateInterval", 50, 2000, 50)
  .name("Fetch every (ms)")
  .onChange(applyLabels)
labelFolder
  .add(settings, "placementInterval", 16, 1000, 8)
  .name("Place every (ms)")
  .onChange(applyLabels)
labelFolder
  .add(settings, "preloadMargin", 0, 1, 0.05)
  .name("Preload margin")
  .onChange(applyLabels)
labelFolder
  .add(settings, "maxLabels", 50, 2000, 50)
  .name("Most labels")
  .onChange(applyLabels)

const viewFolder = gui.addFolder("View")
viewFolder
  .add(settings, "mode", Object.keys(MODES))
  .name("Scene mode")
  .onChange(() => morph(settings.mode))
const places = Object.fromEntries(
  Object.entries(PLACES).map(([name, place]) => [name, () => flyTo(place)]),
)
const placeFolder = viewFolder.addFolder("Fly to").close()
for (const name of Object.keys(places)) placeFolder.add(places, name)
viewFolder
  .add(settings, "deviceResolution")
  .name("Device resolution")
  .onChange(applyResolution)
viewFolder.add(settings, "motionResolution").name("Lower while moving")
viewFolder
  .add(settings, "oit")
  .name("OIT (reloads)")
  .onChange(() => {
    saveHash()
    location.reload()
  })
viewFolder
  .add(settings, "fps")
  .name("Frame rate")
  .onChange(() => {
    scene.debugShowFramesPerSecond = settings.fps
    scene.requestRender()
  })

gui
  .add(
    {
      reset() {
        Object.assign(settings, DEFAULTS)
        for (const c of gui.controllersRecursive()) c.updateDisplay()
        customUrl.show(false)
        morph(settings.mode)
        applyDetail()
        applyResolution()
        void rebuild()
        saveHash()
      },
    },
    "reset",
  )
  .name("Reset settings")

// ── Stats ───────────────────────────────────────────────────────────────────

const stats = element("stats")
setInterval(() => {
  const zoom = view.zoom()
  const s = basemap?.stats
  const lines = [`zoom ${zoom === undefined ? "–" : zoom.toFixed(2)}`]
  if (s && s.rendered > 0)
    lines.push(
      `${s.rendered} tiles painted`,
      `${(s.paintMs / s.rendered).toFixed(1)} ms per tile`,
      `${Math.round(s.features / s.rendered)} features per tile`,
    )
  stats.textContent = lines.join("\n")
}, 500)

scene.debugShowFramesPerSecond = settings.fps
applyResolution()
applyDetail()
void rebuild()

// For poking at the scene from the browser console while developing.
if (import.meta.env.DEV)
  Object.assign(globalThis, {
    demo: {
      widget,
      view,
      get basemap() {
        return basemap
      },
    },
  })
