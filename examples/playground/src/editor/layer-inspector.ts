import { latest } from "@maplibre/maplibre-gl-style-spec"
import type {
  FilterSpecification,
  VectorTileLayer,
} from "@workspace/cesium-vector-tiles"
import {
  drawnAs,
  type Layer,
  sourceLayerOf,
  vectorSourceOf,
} from "./classify.ts"
import {
  initialValue,
  jsonField,
  type PropertySpec,
  propertyRow,
} from "./controls.ts"
import { h, iconButton } from "./dom.ts"
import type { StyleHistory } from "./history.ts"

const reference = latest as unknown as Record<
  string,
  Record<string, PropertySpec> | undefined
>

/** What the inspector needs from the editor around it. */
export interface InspectorHost {
  readonly target: VectorTileLayer
  readonly history: StyleHistory
  /** A value changed: refresh the tree and JSON (not the inspector). */
  changed(): void
  /** The layer list changed: refresh everything. */
  restructured(select?: string): void
  editJson(id: string): void
}

const DRAWN_TEXT = {
  tiles: "Painted into tiles",
  labels: "Drawn as labels",
  skipped: "Not drawn",
}

function uniqueId(base: string, taken: Set<string>): string {
  let id = `${base} copy`
  for (let n = 2; taken.has(id); n++) id = `${base} copy ${n}`
  return id
}

/** Edits one style layer through VectorTileLayer's MapLibre-named setters. */
export class LayerInspector {
  readonly element = h("div", { class: "inspector" })
  private readonly host: InspectorHost

  constructor(host: InspectorHost) {
    this.host = host
  }

  render(id: string | undefined): void {
    const { target } = this.host
    const layer = id === undefined ? undefined : target.getLayer(id)
    if (!layer) {
      this.element.replaceChildren(
        h(
          "p",
          { class: "hint" },
          "Pick a layer to edit it. Edits draw live; ⌘/Ctrl+Z undoes them.",
        ),
      )
      return
    }
    this.element.replaceChildren(
      this.header(layer),
      this.zoomSection(layer),
      ...(layer.type === "background" ? [] : [this.filterSection(layer)]),
      this.groupSection(layer, "layout"),
      this.groupSection(layer, "paint"),
    )
  }

  private header(layer: Layer): HTMLElement {
    const style = this.host.target.getStyle()
    const drawn = drawnAs(layer, vectorSourceOf(style))
    const sourceLayer = sourceLayerOf(layer)
    const meta = [layer.type, sourceLayer && `source layer “${sourceLayer}”`]
      .filter(Boolean)
      .join(" · ")
    return h(
      "div",
      { class: "inspector-header" },
      h(
        "div",
        { class: "title" },
        h("strong", { title: layer.id }, layer.id),
        h(
          "div",
          { class: "actions" },
          iconButton("↑", "Draw above the next layer", () =>
            this.move(layer, 1),
          ),
          iconButton("↓", "Draw below the previous layer", () =>
            this.move(layer, -1),
          ),
          iconButton("⧉", "Duplicate", () => this.duplicate(layer)),
          iconButton("{ }", "Edit as JSON", () => this.host.editJson(layer.id)),
          iconButton("🗑", "Delete", () => this.remove(layer)),
        ),
      ),
      h("div", { class: "meta" }, meta),
      h(
        "div",
        { class: `drawn ${drawn.as}` },
        DRAWN_TEXT[drawn.as] + (drawn.reason ? `: ${drawn.reason}` : ""),
      ),
    )
  }

  private zoomSection(layer: Layer): HTMLElement {
    const { target, history } = this.host
    const min = h("input", {
      type: "number",
      min: "0",
      max: "24",
      step: "0.5",
      value: String(layer.minzoom ?? 0),
    })
    const max = h("input", {
      type: "number",
      min: "0",
      max: "24",
      step: "0.5",
      value: String(layer.maxzoom ?? 24),
    })
    const apply = () => {
      if (!min.validity.valid || !max.validity.valid) return
      history.before(target.getStyle())
      target.setLayerZoomRange(layer.id, Number(min.value), Number(max.value))
      this.host.changed()
    }
    for (const input of [min, max]) {
      input.addEventListener("input", apply)
      input.addEventListener("change", () => history.commit())
    }
    return h(
      "section",
      {},
      h("h4", {}, "Zoom range"),
      h(
        "div",
        { class: "prop" },
        h(
          "label",
          { title: "Shown from minzoom up to (not including) maxzoom" },
          "zoom",
        ),
        h("div", { class: "control zoom" }, min, h("span", {}, "to"), max),
      ),
    )
  }

  private filterSection(layer: Layer): HTMLElement {
    const { target, history } = this.host
    const filter = "filter" in layer ? layer.filter : undefined
    return h(
      "section",
      {},
      h("h4", { title: "Which features this layer draws" }, "Filter"),
      jsonField(
        filter,
        {
          input: (value) => {
            history.before(target.getStyle())
            target.setFilter(layer.id, value as FilterSpecification | undefined)
            this.host.changed()
          },
          commit: () => history.commit(),
        },
        { placeholder: "No filter: every feature", allowEmpty: true },
      ),
    )
  }

  private groupSection(layer: Layer, group: "layout" | "paint"): HTMLElement {
    const { target, history } = this.host
    const specs = reference[`${group}_${layer.type}`] ?? {}
    const values = (layer[group as keyof Layer] ?? {}) as Record<
      string,
      unknown
    >
    const set = (name: string, value: unknown) => {
      history.before(target.getStyle())
      if (group === "paint") target.setPaintProperty(layer.id, name, value)
      else target.setLayoutProperty(layer.id, name, value)
      this.host.changed()
    }
    const rows = Object.keys(values)
      .filter((name) => specs[name])
      .map((name) =>
        propertyRow(name, specs[name] as PropertySpec, values[name], {
          input: (value) => set(name, value),
          commit: () => history.commit(),
          remove: () => {
            set(name, undefined)
            history.commit()
            this.render(layer.id)
          },
        }),
      )
    const unset = Object.keys(specs).filter((name) => !(name in values))
    const add = h(
      "select",
      { class: "add", title: `Set another ${group} property` },
      h("option", { value: "" }, `+ ${group} property…`),
      ...unset.map((name) => h("option", { value: name }, name)),
    )
    add.addEventListener("change", () => {
      const name = add.value
      const spec = specs[name]
      if (!spec) return
      set(name, initialValue(spec))
      history.commit()
      this.render(layer.id)
    })
    return h(
      "section",
      {},
      h("h4", {}, group === "paint" ? "Paint" : "Layout"),
      ...rows,
      rows.length ? false : h("p", { class: "hint" }, "Defaults only."),
      unset.length ? add : false,
    )
  }

  /** Moves a layer one step in draw order (+1 = drawn above the next). */
  private move(layer: Layer, step: 1 | -1): void {
    const { target, history } = this.host
    const ids = target.getStyle().layers.map((l) => l.id)
    const index = ids.indexOf(layer.id)
    if (step > 0 && index === ids.length - 1) return
    if (step < 0 && index === 0) return
    history.record(target.getStyle())
    // moveLayer puts it before (below) beforeId; undefined = top.
    target.moveLayer(layer.id, step > 0 ? ids[index + 2] : ids[index - 1])
    this.host.restructured(layer.id)
  }

  private duplicate(layer: Layer): void {
    const { target, history } = this.host
    const style = target.getStyle()
    const ids = style.layers.map((l) => l.id)
    const copy = { ...layer, id: uniqueId(layer.id, new Set(ids)) }
    history.record(style)
    target.addLayer(copy, ids[ids.indexOf(layer.id) + 1])
    this.host.restructured(copy.id)
  }

  private remove(layer: Layer): void {
    const { target, history } = this.host
    const ids = target.getStyle().layers.map((l) => l.id)
    const index = ids.indexOf(layer.id)
    history.record(target.getStyle())
    target.removeLayer(layer.id)
    this.host.restructured(ids[index + 1] ?? ids[index - 1])
  }
}
