import type { VectorTileLayer } from "@workspace/cesium-vector-tiles"
import type GUI from "lil-gui"
import type { Controller } from "lil-gui"

/** The colour property each layer type is edited through. */
const COLOR: Record<string, string> = {
  background: "background-color",
  fill: "fill-color",
  line: "line-color",
  symbol: "text-color",
}

const probe = document.createElement("canvas").getContext("2d")

/** Any CSS colour as #rrggbb (lil-gui's colour control needs hex). */
function toHex(value: unknown, fallback = "#888888"): string {
  if (typeof value !== "string" || !probe) return fallback
  probe.fillStyle = fallback
  probe.fillStyle = value
  const parsed = probe.fillStyle
  if (parsed.startsWith("#")) return parsed
  const rgb = parsed
    .match(/[\d.]+/g)
    ?.slice(0, 3)
    .map(Number)
  if (!rgb) return fallback
  return `#${rgb.map((c) => Math.round(c).toString(16).padStart(2, "0")).join("")}`
}

/**
 * A panel folder that edits one style layer at a time through
 * `setPaintProperty` / `setLayoutProperty`: colour, line width and
 * visibility. Edits apply while dragging; the layer batches them.
 */
export class StyleEditor {
  private readonly folder: GUI
  private readonly state = {
    layer: "",
    color: "#888888",
    width: 1,
    visible: true,
  }
  private layerControl: Controller | undefined
  private readonly color: Controller
  private readonly width: Controller
  private readonly visible: Controller
  private target: VectorTileLayer | undefined

  constructor(parent: GUI) {
    this.folder = parent.addFolder("Style editor").close()
    this.color = this.folder
      .addColor(this.state, "color")
      .name("Colour")
      .onChange((value: string) => {
        const layer = this.current()
        if (layer && this.target)
          this.target.setPaintProperty(layer.id, COLOR[layer.type], value)
      })
    this.width = this.folder
      .add(this.state, "width", 0, 20, 0.25)
      .name("Line width")
      .onChange((value: number) =>
        this.target?.setPaintProperty(this.state.layer, "line-width", value),
      )
    this.visible = this.folder
      .add(this.state, "visible")
      .name("Visible")
      .onChange((value: boolean) =>
        this.target?.setLayoutProperty(
          this.state.layer,
          "visibility",
          value ? "visible" : "none",
        ),
      )
  }

  /** Edits `layer`'s style; lists its layers. */
  attach(layer: VectorTileLayer | undefined): void {
    this.target = layer
    const ids = (layer?.getStyle().layers ?? [])
      .filter((l) => l.type in COLOR)
      .map((l) => l.id)
    if (!ids.includes(this.state.layer)) this.state.layer = ids[0] ?? ""
    this.layerControl?.destroy()
    this.layerControl = this.folder
      .add(this.state, "layer", ids)
      .name("Layer")
      .onChange(() => this.load())
    // Keep the layer picker first.
    this.folder.$children.prepend(this.layerControl.domElement)
    this.load()
  }

  private current() {
    return this.target?.getLayer(this.state.layer)
  }

  /** Shows the picked layer's current values. */
  private load(): void {
    const layer = this.current()
    if (!layer || !this.target) return
    this.state.color = toHex(
      this.target.getPaintProperty(layer.id, COLOR[layer.type]),
    )
    const width = this.target.getPaintProperty(layer.id, "line-width")
    this.state.width = typeof width === "number" ? width : 1
    this.state.visible =
      this.target.getLayoutProperty(layer.id, "visibility") !== "none"
    this.width.show(layer.type === "line")
    for (const control of [this.color, this.width, this.visible])
      control.updateDisplay()
  }
}
