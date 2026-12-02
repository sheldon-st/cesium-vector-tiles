import "./editor.css"
import type {
  LayerSpecification,
  VectorStyle,
  VectorTileError,
  VectorTileLayer,
} from "@workspace/cesium-vector-tiles"
import { GROUP_BY, type GroupBy } from "./classify.ts"
import { h, iconButton, isTyping } from "./dom.ts"
import { StyleHistory } from "./history.ts"
import { JsonEditor, type JsonScope } from "./json-editor.ts"
import { LayerInspector } from "./layer-inspector.ts"
import { LayerTree } from "./layer-tree.ts"

type Tab = "layers" | "json"

interface Saved {
  open: boolean
  width: number
  tab: Tab
  groupBy: GroupBy
}

const STORAGE_KEY = "vector-tiles-demo.editor"
const MIN_WIDTH = 300

function readSaved(): Saved {
  const defaults: Saved = {
    open: false,
    width: 400,
    tab: "layers",
    groupBy: "theme",
  }
  try {
    return {
      ...defaults,
      ...JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}"),
    }
  } catch {
    return defaults
  }
}

/** Removes `prefix` (e.g. `layers[3]`) from each `key: message` line. */
function relativeTo(message: string, prefix: string): string {
  return message
    .split("\n")
    .map((line) =>
      line.startsWith(prefix)
        ? line.slice(prefix.length).replace(/^\./, "")
        : line,
    )
    .join("\n")
}

/**
 * A docked style editor for a VectorTileLayer: a layer tree grouped by map
 * theme with an inspector for the picked layer, and a JSON editor for the
 * whole style or one layer. Every edit goes through the layer's public,
 * MapLibre-named API.
 */
export class StyleEditor {
  readonly element: HTMLElement
  private readonly history = new StyleHistory()
  private readonly tree: LayerTree
  private readonly inspector: LayerInspector
  private readonly json: JsonEditor
  private readonly panels: Record<Tab, HTMLElement>
  private readonly tabs: Record<Tab, HTMLButtonElement>
  private readonly undoButton: HTMLButtonElement
  private readonly redoButton: HTMLButtonElement
  private readonly message = h("div", { class: "message", role: "status" })
  private readonly onLayout: () => void
  private readonly saved = readSaved()
  private layer: VectorTileLayer | undefined
  private offError: (() => void) | undefined
  private selected: string | undefined
  private queued = false

  constructor(options: { onLayout: () => void }) {
    this.onLayout = options.onLayout
    this.tree = new LayerTree({
      select: (id) => this.select(id),
      setVisible: (ids, visible) => this.setVisible(ids, visible),
      moveAbove: (id, aboveId) => this.moveAbove(id, aboveId),
      refresh: () => this.renderTree(),
    })
    this.tree.groupBy = this.saved.groupBy
    const editor = this
    this.inspector = new LayerInspector({
      get target() {
        return editor.target
      },
      history: this.history,
      changed: () => this.changed(),
      restructured: (id) => this.restructured(id),
      editJson: (id) => {
        this.showTab("json")
        this.json.setScope({ layer: id })
      },
    })
    this.json = new JsonEditor({
      style: () => this.target.getStyle(),
      apply: (scope, value) => this.applyJson(scope, value),
    })

    const search = h("input", {
      type: "search",
      placeholder: "Find layers",
      "aria-label": "Find layers",
    })
    search.addEventListener("input", () => {
      this.tree.query = search.value
      this.renderTree()
    })
    const groupBy = h(
      "select",
      { title: "Group layers by" },
      ...Object.entries(GROUP_BY).map(([label, value]) =>
        h("option", { value, selected: value === this.tree.groupBy }, label),
      ),
    )
    groupBy.addEventListener("change", () => {
      this.tree.groupBy = groupBy.value as GroupBy
      this.save({ groupBy: this.tree.groupBy })
      this.renderTree()
    })

    this.undoButton = iconButton("↶", "Undo (⌘/Ctrl+Z)", () => void this.undo())
    this.redoButton = iconButton(
      "↷",
      "Redo (⌘/Ctrl+Shift+Z)",
      () => void this.redo(),
    )
    this.history.onChange = () => this.updateHistoryButtons()

    const tab = (id: Tab, label: string) =>
      h(
        "button",
        { type: "button", role: "tab", onclick: () => this.showTab(id) },
        label,
      )
    this.tabs = { layers: tab("layers", "Layers"), json: tab("json", "JSON") }
    this.panels = {
      layers: h(
        "div",
        { class: "panel layers", role: "tabpanel" },
        h("div", { class: "toolbar" }, search, groupBy),
        this.tree.element,
        this.inspector.element,
      ),
      json: h("div", { class: "panel", role: "tabpanel" }, this.json.element),
    }

    const resize = h("div", { class: "resize", title: "Drag to resize" })
    resize.addEventListener("pointerdown", (down) =>
      this.dragWidth(resize, down),
    )

    this.element = h(
      "aside",
      { id: "editor", "aria-label": "Style editor" },
      h(
        "header",
        {},
        h("strong", {}, "Style editor"),
        h(
          "div",
          { class: "tabs", role: "tablist" },
          this.tabs.layers,
          this.tabs.json,
        ),
        h(
          "div",
          { class: "actions" },
          this.undoButton,
          this.redoButton,
          iconButton("×", "Close", () => this.toggle(false)),
        ),
      ),
      this.panels.layers,
      this.panels.json,
      this.message,
      resize,
    )
    document.body.append(this.element)
    document.addEventListener("keydown", (event) => this.onKey(event))
    this.setWidth(this.saved.width)
    this.showTab(this.saved.tab)
    this.toggle(this.saved.open)
    this.updateHistoryButtons()
  }

  get open(): boolean {
    return document.body.classList.contains("editor-open")
  }

  toggle(open = !this.open): void {
    document.body.classList.toggle("editor-open", open)
    this.save({ open })
    if (open && this.layer && this.saved.tab === "json") this.json.shown()
    this.onLayout()
  }

  /** Edits `layer`'s style; call again after its style is replaced. */
  attach(layer: VectorTileLayer | undefined): void {
    if (layer !== this.layer) {
      this.offError?.()
      this.offError = layer?.errorEvent.addEventListener((error) =>
        this.onError(error),
      )
    }
    this.layer = layer
    this.history.clear()
    if (!layer) return
    if (this.selected && !layer.getLayer(this.selected))
      this.selected = undefined
    this.renderAll()
    this.json.invalidate(this.saved.tab === "json" && this.open)
  }

  private get target(): VectorTileLayer {
    if (!this.layer) throw new Error("The style editor has no layer")
    return this.layer
  }

  private save(patch: Partial<Saved>): void {
    Object.assign(this.saved, patch)
    localStorage.setItem(STORAGE_KEY, JSON.stringify(this.saved))
  }

  private showTab(tab: Tab): void {
    this.save({ tab })
    for (const id of ["layers", "json"] as const) {
      this.panels[id].hidden = id !== tab
      this.tabs[id].setAttribute("aria-selected", String(id === tab))
    }
    if (tab === "json" && this.layer) this.json.shown()
  }

  private renderAll(): void {
    if (!this.layer) return
    this.renderTree()
    this.inspector.render(this.selected)
  }

  private renderTree(): void {
    if (this.layer) this.tree.render(this.layer.getStyle(), this.selected)
  }

  /** A value changed: redraw the tree (once a frame) and the JSON. */
  private changed(): void {
    this.say("")
    if (this.queued) return
    this.queued = true
    requestAnimationFrame(() => {
      this.queued = false
      this.renderTree()
      this.json.invalidate(this.saved.tab === "json" && this.open)
    })
  }

  private restructured(select = this.selected): void {
    this.selected = select
    this.say("")
    this.renderAll()
    this.tree.reveal()
    this.json.invalidate(this.saved.tab === "json" && this.open)
  }

  private select(id: string): void {
    this.selected = id
    this.renderTree()
    this.tree.reveal()
    this.inspector.render(id)
  }

  private setVisible(ids: string[], visible: boolean): void {
    const target = this.target
    this.history.record(target.getStyle())
    for (const id of ids)
      target.setLayoutProperty(id, "visibility", visible ? "visible" : "none")
    if (this.selected && ids.includes(this.selected))
      this.inspector.render(this.selected)
    this.changed()
  }

  /** Draws `id` directly above `aboveId`. */
  private moveAbove(id: string, aboveId: string): void {
    const target = this.target
    const ids = target
      .getStyle()
      .layers.map((l) => l.id)
      .filter((other) => other !== id)
    this.history.record(target.getStyle())
    target.moveLayer(id, ids[ids.indexOf(aboveId) + 1])
    this.restructured(id)
  }

  private async undo(): Promise<void> {
    if (!this.layer) return
    await this.travel(this.history.undo(this.layer.getStyle()))
  }

  private async redo(): Promise<void> {
    if (!this.layer) return
    await this.travel(this.history.redo(this.layer.getStyle()))
  }

  private async travel(style: VectorStyle | undefined): Promise<void> {
    if (!style || !this.layer) return
    try {
      await this.layer.setStyle(style)
    } catch (error) {
      this.say(String((error as Error).message ?? error), true)
    }
    this.restructured()
  }

  private async applyJson(scope: JsonScope, value: unknown): Promise<void> {
    const target = this.target
    const before = target.getStyle()
    if (scope === "style") {
      await target.setStyle(value as VectorStyle)
      this.history.record(before)
      this.restructured()
      return
    }
    const next = value as LayerSpecification
    const ids = before.layers.map((l) => l.id)
    const index = ids.indexOf(scope.layer)
    if (typeof next.id !== "string" || !next.id)
      throw new Error("id: A layer needs an id")
    if (next.id !== scope.layer && ids.includes(next.id))
      throw new Error(`id: There is already a layer "${next.id}"`)
    // Worker validation errors arrive as events, not rejections.
    let failure: VectorTileError | undefined
    const off = target.errorEvent.addEventListener((error) => {
      if (error.kind === "style") failure = error
    })
    try {
      if (index >= 0) target.removeLayer(scope.layer)
      target.addLayer(next, index >= 0 ? ids[index + 1] : undefined)
      await target.idle()
    } finally {
      off()
    }
    if (failure)
      throw new Error(relativeTo(failure.message, `layers[${index}]`))
    this.history.record(before)
    this.restructured(next.id)
  }

  private onError(error: VectorTileError): void {
    if (error.kind !== "style") return
    // The layer dropped the edit: show the style as drawn again.
    void this.target.idle().then(() => {
      this.renderAll()
      this.json.invalidate(this.saved.tab === "json" && this.open)
      this.say(`Edit rejected: ${error.message}`, true)
    })
  }

  private onKey(event: KeyboardEvent): void {
    if (!this.layer || !(event.metaKey || event.ctrlKey) || isTyping(event))
      return
    const key = event.key.toLowerCase()
    if (key === "z" && !event.shiftKey) void this.undo()
    else if ((key === "z" && event.shiftKey) || key === "y") void this.redo()
    else return
    event.preventDefault()
  }

  private updateHistoryButtons(): void {
    this.undoButton.disabled = !this.history.canUndo
    this.redoButton.disabled = !this.history.canRedo
  }

  private say(text: string, error = false): void {
    this.message.textContent = text
    this.message.classList.toggle("error", error)
  }

  private setWidth(width: number): void {
    const max = Math.max(MIN_WIDTH, innerWidth * 0.7)
    const clamped = Math.round(Math.min(max, Math.max(MIN_WIDTH, width)))
    document.documentElement.style.setProperty("--editor-width", `${clamped}px`)
    this.save({ width: clamped })
  }

  private dragWidth(handle: HTMLElement, down: PointerEvent): void {
    handle.setPointerCapture(down.pointerId)
    const start = this.saved.width - down.clientX
    const move = (event: PointerEvent) => {
      this.setWidth(start + event.clientX)
      this.onLayout()
    }
    handle.addEventListener("pointermove", move)
    handle.addEventListener(
      "pointerup",
      () => handle.removeEventListener("pointermove", move),
      { once: true },
    )
  }
}
