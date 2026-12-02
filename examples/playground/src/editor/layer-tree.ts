import type { VectorStyle } from "@artish-io/cesium-vector-tiles"
import {
  drawnAs,
  type GroupBy,
  groupLayers,
  isVisible,
  type Layer,
  sourceLayerOf,
  vectorSourceOf,
} from "./classify.ts"
import { firstColor } from "./controls.ts"
import { h } from "./dom.ts"

export interface TreeHandlers {
  select(id: string): void
  setVisible(ids: string[], visible: boolean): void
  /** Draw `id` directly above `aboveId` (in draw order). */
  moveAbove(id: string, aboveId: string): void
  /** A group was opened or closed: render again. */
  refresh(): void
}

const COLOR_PROPERTY: Record<string, string> = {
  background: "background-color",
  fill: "fill-color",
  line: "line-color",
  symbol: "text-color",
  circle: "circle-color",
  "fill-extrusion": "fill-extrusion-color",
}

function swatch(layer: Layer): HTMLElement {
  const paint = (layer.paint ?? {}) as Record<string, unknown>
  const name = COLOR_PROPERTY[layer.type]
  const color = (name && firstColor(paint[name])) || "transparent"
  const element = h("span", { class: `swatch ${layer.type}` })
  if (layer.type === "symbol") {
    element.textContent = "T"
    element.style.color = color
  } else element.style.setProperty("--swatch", color)
  return element
}

function matches(layer: Layer, query: string): boolean {
  if (!query) return true
  const text = `${layer.id} ${layer.type} ${sourceLayerOf(layer) ?? ""}`
  return text.toLowerCase().includes(query)
}

/**
 * The style's layers, top of the map first, grouped by theme, source layer,
 * or not at all (draw order, where rows can be dragged to reorder).
 */
export class LayerTree {
  readonly element = h("div", {
    class: "tree",
    role: "tree",
    tabIndex: 0,
    "aria-label": "Style layers",
  })
  groupBy: GroupBy = "theme"
  query = ""
  private readonly collapsed = new Set<string>()
  private readonly handlers: TreeHandlers
  private visibleIds: string[] = []
  private selected: string | undefined
  private dragging: string | undefined

  constructor(handlers: TreeHandlers) {
    this.handlers = handlers
    this.element.addEventListener("keydown", (event) => this.onKey(event))
  }

  render(style: VectorStyle, selected: string | undefined): void {
    this.selected = selected
    const scroll = this.element.scrollTop
    const source = vectorSourceOf(style)
    const query = this.query.trim().toLowerCase()
    this.visibleIds = []
    const children: HTMLElement[] = []
    for (const group of groupLayers(style, this.groupBy)) {
      const layers = group.layers.filter((layer) => matches(layer, query))
      if (!layers.length) continue
      const open = Boolean(query) || !this.collapsed.has(group.key)
      if (this.groupBy !== "order")
        children.push(this.groupRow(group.key, group.label, layers, open))
      if (!open) continue
      for (const layer of layers) {
        this.visibleIds.push(layer.id)
        children.push(this.layerRow(layer, source))
      }
    }
    if (!children.length)
      children.push(h("p", { class: "hint" }, "No layers match."))
    this.element.replaceChildren(...children)
    this.element.scrollTop = scroll
  }

  /** Scrolls the selected row into view. */
  reveal(): void {
    this.element
      .querySelector(".layer.selected")
      ?.scrollIntoView({ block: "nearest" })
  }

  private groupRow(
    key: string,
    label: string,
    layers: Layer[],
    open: boolean,
  ): HTMLElement {
    const shown = layers.filter(isVisible).length
    const box = h("input", {
      type: "checkbox",
      title: "Show or hide the whole group",
      checked: shown === layers.length,
      indeterminate: shown > 0 && shown < layers.length,
    })
    box.addEventListener("click", (event) => event.stopPropagation())
    box.addEventListener("change", () =>
      this.handlers.setVisible(
        layers.map((l) => l.id),
        box.checked,
      ),
    )
    return h(
      "div",
      {
        class: `group${open ? " open" : ""}`,
        role: "treeitem",
        "aria-expanded": String(open),
        onclick: () => {
          if (this.collapsed.has(key)) this.collapsed.delete(key)
          else this.collapsed.add(key)
          this.handlers.refresh()
        },
      },
      h("span", { class: "caret" }, "▸"),
      box,
      h("span", { class: "name" }, label),
      h("span", { class: "count" }, `${shown}/${layers.length}`),
    )
  }

  private layerRow(layer: Layer, source: string | undefined): HTMLElement {
    const drawn = drawnAs(layer, source)
    const box = h("input", {
      type: "checkbox",
      title: "Visible",
      checked: isVisible(layer),
    })
    box.addEventListener("click", (event) => event.stopPropagation())
    box.addEventListener("change", () =>
      this.handlers.setVisible([layer.id], box.checked),
    )
    const row = h(
      "div",
      {
        class: [
          "layer",
          this.groupBy === "order" ? "flat" : "",
          layer.id === this.selected ? "selected" : "",
          isVisible(layer) ? "" : "hidden-layer",
        ].join(" "),
        role: "treeitem",
        "aria-selected": String(layer.id === this.selected),
        onclick: () => this.handlers.select(layer.id),
      },
      box,
      swatch(layer),
      h("span", { class: "name", title: layer.id }, layer.id),
      drawn.as === "tiles"
        ? false
        : h(
            "span",
            {
              class: `badge ${drawn.as}`,
              title: drawn.reason ? `Not drawn: ${drawn.reason}` : "Label",
            },
            drawn.as === "labels" ? "label" : "not drawn",
          ),
    )
    if (this.groupBy === "order") this.draggable(row, layer.id)
    return row
  }

  private draggable(row: HTMLElement, id: string): void {
    row.draggable = true
    row.addEventListener("dragstart", (event) => {
      this.dragging = id
      event.dataTransfer?.setData("text/plain", id)
      row.classList.add("dragging")
    })
    row.addEventListener("dragend", () => {
      this.dragging = undefined
      row.classList.remove("dragging")
    })
    row.addEventListener("dragover", (event) => {
      if (!this.dragging || this.dragging === id) return
      event.preventDefault()
      row.classList.add("drop")
    })
    row.addEventListener("dragleave", () => row.classList.remove("drop"))
    row.addEventListener("drop", (event) => {
      event.preventDefault()
      row.classList.remove("drop")
      if (this.dragging && this.dragging !== id)
        this.handlers.moveAbove(this.dragging, id)
    })
  }

  private onKey(event: KeyboardEvent): void {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return
    if (event.target !== this.element) return
    event.preventDefault()
    const index = this.selected ? this.visibleIds.indexOf(this.selected) : -1
    const next =
      this.visibleIds[
        event.key === "ArrowDown"
          ? Math.min(this.visibleIds.length - 1, index + 1)
          : Math.max(0, index - 1)
      ]
    if (next) this.handlers.select(next)
  }
}
