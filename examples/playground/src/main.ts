import "cesium/Build/Cesium/Widgets/widgets.css"
import "./app.css"
import {
  type VectorStyle,
  type VectorTileError,
  VectorTileLayer,
} from "@artish-io/cesium-vector-tiles"
import {
  BoundingSphere,
  Cartesian2,
  Cartesian3,
  Cartographic,
  Math as CesiumMath,
  CesiumWidget,
  ImageryLayer,
  SceneMode,
  SplitDirection,
  UrlTemplateImageryProvider,
  WebMercatorProjection,
} from "cesium"
import GUI from "lil-gui"
import { StyleEditor } from "./editor/style-editor.ts"
import { LANGUAGES, withLanguageState } from "./language.ts"
import { installMotionResolution } from "./motion-resolution.ts"
import {
  CARTO_CREDIT,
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
  // A lean renderer setup for a basemap: no star field, and no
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

/** Web Mercator zoom at the centre of the view, as MapLibre counts it. */
function mapLibreZoom(): number | undefined {
  const { canvas, camera } = scene
  const w = canvas.clientWidth
  const h = canvas.clientHeight
  const center = camera.pickEllipsoid(new Cartesian2(w / 2, h / 2))
  if (!center || scene.mode === SceneMode.MORPHING) return undefined
  const metersPerPixel = camera.getPixelSize(new BoundingSphere(center), w, h)
  // 2D and Columbus view are drawn in Web Mercator meters already.
  const scale =
    scene.mode === SceneMode.SCENE3D
      ? Math.cos(Cartographic.fromCartesian(center).latitude)
      : 1
  return Math.log2((156543.03392804097 * scale) / metersPerPixel) - 1
}

/** A tilted 3D view over London, to try labels with pitch. */
function tiltedView(): void {
  const look = () =>
    scene.camera.setView({
      destination: Cartesian3.fromDegrees(-0.1, 51.45, 3000),
      orientation: { heading: 0, pitch: -0.6, roll: 0 },
    })
  settings.mode = "3D"
  for (const c of gui.controllersRecursive()) c.updateDisplay()
  if (scene.mode === SceneMode.SCENE3D) {
    look()
    return
  }
  const done = scene.morphComplete.addEventListener(() => {
    done()
    look()
  })
  scene.morphTo3D(0)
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

let layer: VectorTileLayer | undefined
let rasterLayer: ImageryLayer | undefined
let buildToken = 0
let editor: StyleEditor | undefined

function styleUrl(): string {
  return settings.style === "custom"
    ? settings.customStyleUrl.trim()
    : (STYLES[settings.style] ?? STYLES.positron).styleUrl
}

/**
 * The style as an object: fetched here so the demo can make its label
 * language a `global-state` value before handing it over.
 */
async function fetchStyle(url: string): Promise<VectorStyle> {
  const response = await fetch(withCartoKey(url))
  if (!response.ok) throw new Error(`HTTP ${response.status} for ${url}`)
  return withLanguageState(await response.json(), settings.lang)
}

function labelOptions() {
  const { labels: _show, ...options } = settings
  return options
}

function onError(error: VectorTileError): void {
  // Layers the renderer can't draw yet (icons, patterns) are expected.
  if (error.kind === "unsupported") console.info(error.layerId, error.message)
  else showStatus(error.message, true)
}

/**
 * Loads the selected style. An existing layer switches style in place
 * (`setStyle`: same source, decoded tiles reused, no blank frame); a new
 * paint resolution needs a new layer.
 */
async function loadStyle(newLayer = false): Promise<void> {
  const url = styleUrl()
  if (!url) {
    showStatus("Enter a MapLibre style URL with one vector source.", true)
    return
  }
  const token = ++buildToken
  showStatus("Loading style…")
  try {
    const style = await fetchStyle(url)
    if (token !== buildToken) return
    if (layer && !newLayer) await layer.setStyle(style, { baseUrl: url })
    else await replaceLayer(style, url, token)
  } catch (error) {
    if (token === buildToken)
      showStatus(`Couldn't load the style: ${String(error)}`, true)
    return
  }
  if (token !== buildToken) return
  showStatus("")
  editor?.attach(layer)
  applyCompare()
}

async function replaceLayer(
  style: VectorStyle,
  url: string,
  token: number,
): Promise<void> {
  const next = await VectorTileLayer.fromStyle(style, {
    baseUrl: url,
    // No `credit`: the attribution is the style source's, so it follows the
    // style when `setStyle` switches to another provider's.
    transformRequest: (resource) => withCartoKey(resource),
    pixelRatio: settings.pixelRatio || undefined,
    globalState: { lang: settings.lang },
    labels: labelOptions(),
  })
  if (token !== buildToken || widget.isDestroyed()) {
    next.destroy()
    return
  }
  next.errorEvent.addEventListener(onError)
  next.addTo(widget)
  layer?.destroy()
  layer = next
  applyLabels()
}

function applyLabels(): void {
  const labels = layer?.labels
  if (!labels) return
  labels.show = settings.labels
  labels.setOptions(labelOptions())
}

function applyLanguage(): void {
  layer?.setGlobalStateProperty("lang", settings.lang)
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
  const raster = STYLES[settings.style]?.raster
  const on = settings.compare && raster !== undefined
  if (rasterLayer) {
    scene.imageryLayers.remove(rasterLayer, true)
    rasterLayer = undefined
  }
  if (raster !== undefined && on) {
    rasterLayer = new ImageryLayer(
      new UrlTemplateImageryProvider({
        url: withCartoKey(raster),
        subdomains: ["a", "b", "c", "d"],
        credit: CARTO_CREDIT,
        // @2x tiles drawn at 512 px, the usual setup for raster basemaps.
        tileWidth: 512,
        tileHeight: 512,
        maximumLevel: 20,
      }),
      { splitDirection: SplitDirection.LEFT },
    )
    scene.imageryLayers.add(rasterLayer, 0)
  }
  if (layer?.imageryLayer)
    layer.imageryLayer.splitDirection = on
      ? SplitDirection.RIGHT
      : SplitDirection.NONE
  divider.hidden = !on
  placeDivider()
  scene.requestRender()
}

/** Puts the swipe handle at the split, over the map (not the editor). */
function placeDivider(): void {
  const rect = element("map").getBoundingClientRect()
  divider.style.left = `${rect.left + scene.splitPosition * rect.width}px`
}
addEventListener("resize", placeDivider)

divider.addEventListener("pointerdown", (down) => {
  divider.setPointerCapture(down.pointerId)
  const move = (event: PointerEvent) => {
    const rect = element("map").getBoundingClientRect()
    const x = (event.clientX - rect.left) / rect.width
    scene.splitPosition = Math.min(0.95, Math.max(0.05, x))
    placeDivider()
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
    syncStyleControls()
    void loadStyle()
  })
const customUrl = styleFolder
  .add(settings, "customStyleUrl")
  .name("Style URL")
  .onFinishChange(() => void loadStyle())
  .show(settings.style === "custom")
const compareControl = styleFolder
  .add(settings, "compare")
  .name(HAS_CARTO_KEY ? "Swipe vs raster" : "Swipe vs raster (needs key)")
  .onChange(applyCompare)

/** Shows and enables the controls that apply to the selected style. */
function syncStyleControls(): void {
  customUrl.show(settings.style === "custom")
  // Only some presets have raster tiles to swipe against.
  compareControl.enable(STYLES[settings.style]?.raster !== undefined)
}
syncStyleControls()
styleFolder.add({ edit: () => editor?.toggle() }, "edit").name("Style editor…")

const tileFolder = gui.addFolder("Tiles")
tileFolder
  .add(settings, "detail", 0.35, 2, 0.05)
  .name("Screen-space error")
  .onChange(applyDetail)
tileFolder
  .add(settings, "pixelRatio", { Screen: 0, "1×": 1, "2×": 2 })
  .name("Paint for")
  .onChange(() => void loadStyle(true))

const labelFolder = gui.addFolder("Labels")
labelFolder.add(settings, "labels").name("Show").onChange(applyLabels)
labelFolder
  .add(settings, "lang", LANGUAGES)
  .name("Language (global state)")
  .onChange(applyLanguage)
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
viewFolder.add({ tiltedView }, "tiltedView").name("Tilted 3D view")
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
        syncStyleControls()
        morph(settings.mode)
        applyDetail()
        applyResolution()
        void loadStyle(true)
        saveHash()
      },
    },
    "reset",
  )
  .name("Reset settings")

editor = new StyleEditor({ onLayout: placeDivider })

// ── Stats ───────────────────────────────────────────────────────────────────

const stats = element("stats")
setInterval(() => {
  const zoom = mapLibreZoom()
  const s = layer?.stats
  const lines = [`zoom ${zoom === undefined ? "–" : zoom.toFixed(2)}`]
  if (s && s.tiles > 0)
    lines.push(
      `${s.tiles} tiles painted`,
      `${(s.paintMs / s.tiles).toFixed(1)} ms per tile`,
      `${Math.round(s.features / s.tiles)} features per tile`,
    )
  stats.textContent = lines.join("\n")
}, 500)

scene.debugShowFramesPerSecond = settings.fps
applyResolution()
applyDetail()
void loadStyle(true)

// For poking at the scene from the browser console while developing.
if (import.meta.env.DEV)
  Object.assign(globalThis, {
    demo: {
      widget,
      get layer() {
        return layer
      },
    },
  })
