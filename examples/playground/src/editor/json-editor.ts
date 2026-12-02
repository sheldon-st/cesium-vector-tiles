import { json, jsonParseLinter } from "@codemirror/lang-json"
import { ensureSyntaxTree, syntaxTree } from "@codemirror/language"
import {
  type Diagnostic,
  forceLinting,
  linter,
  lintGutter,
  setDiagnostics,
} from "@codemirror/lint"
import { type EditorState, Prec } from "@codemirror/state"
import { oneDark } from "@codemirror/theme-one-dark"
import { EditorView, keymap } from "@codemirror/view"
import { format, validateStyleMin } from "@maplibre/maplibre-gl-style-spec"
import type { VectorStyle } from "@workspace/cesium-vector-tiles"
import { basicSetup } from "codemirror"
import { drawnAs, type Layer, vectorSourceOf } from "./classify.ts"
import { h } from "./dom.ts"

type Path = (string | number)[]
type SyntaxNode = ReturnType<typeof syntaxTree>["topNode"]

/** `layers[3].paint.fill-color` → ["layers", 3, "paint", "fill-color"]. */
function parsePath(key: string): Path {
  return [...key.matchAll(/([^.[\]]+)|\[(\d+)\]/g)].map((m) =>
    m[2] === undefined ? m[1] : Number(m[2]),
  )
}

const VALUES = new Set([
  "Object",
  "Array",
  "String",
  "Number",
  "True",
  "False",
  "Null",
])

function children(node: SyntaxNode): SyntaxNode[] {
  const out: SyntaxNode[] = []
  for (let child = node.firstChild; child; child = child.nextSibling)
    out.push(child)
  return out
}

function propertyName(
  state: EditorState,
  node: SyntaxNode,
): string | undefined {
  try {
    return JSON.parse(state.sliceDoc(node.from, node.to))
  } catch {
    return undefined
  }
}

/** Where `path` is in the document: its first line, or the nearest parent. */
function locate(state: EditorState, path: Path): { from: number; to: number } {
  const tree =
    ensureSyntaxTree(state, state.doc.length, 500) ?? syntaxTree(state)
  let node = children(tree.topNode).find((n) => VALUES.has(n.name))
  if (!node) return { from: 0, to: 0 }
  for (const segment of path) {
    let next: SyntaxNode | undefined
    if (node.name === "Object" && typeof segment === "string") {
      for (const property of children(node)) {
        const key = property.getChild("PropertyName")
        if (!key || propertyName(state, key) !== segment) continue
        next = children(property).find((n) => VALUES.has(n.name)) ?? key
        break
      }
    } else if (node.name === "Array" && typeof segment === "number")
      next = children(node).filter((n) => VALUES.has(n.name))[segment]
    if (!next) break
    node = next
  }
  const line = state.doc.lineAt(node.from)
  return {
    from: node.from,
    to: Math.max(node.from + 1, Math.min(node.to, line.to)),
  }
}

/** Validation messages (`key: message`, one per line) as diagnostics. */
function diagnose(
  state: EditorState,
  messages: string[],
  severity: Diagnostic["severity"],
  root: Path = [],
): Diagnostic[] {
  return messages.flatMap((text) => {
    const split = text.indexOf(": ")
    const key = split > 0 ? text.slice(0, split) : ""
    const message = split > 0 ? text.slice(split + 2) : text
    let path = parsePath(key)
    if (root.length) {
      if (root.some((segment, i) => path[i] !== segment)) return []
      path = path.slice(root.length)
    }
    return [{ ...locate(state, path), severity, message }]
  })
}

export type JsonScope = "style" | { layer: string }

export interface JsonHost {
  /** The style as drawn (with every edit so far). */
  style(): VectorStyle
  /** Applies the edited JSON. Rejects with the validation errors. */
  apply(scope: JsonScope, value: unknown): Promise<void>
}

const pretty = (value: unknown) => format(value, 2)

/**
 * The whole style, or one layer, as JSON in CodeMirror: MapLibre's
 * validator marks errors as you type, ⌘/Ctrl+Enter or ⌘/Ctrl+S applies.
 */
export class JsonEditor {
  readonly element: HTMLElement
  private readonly host: JsonHost
  private readonly view: EditorView
  private readonly status = h("span", { class: "status" })
  private readonly scopeSelect = h(
    "select",
    { title: "What to edit" },
    h("option", { value: "style" }, "Whole style"),
  )
  private scope: JsonScope = "style"
  private loaded = ""
  private stale = true

  constructor(host: JsonHost) {
    this.host = host
    const file = h("input", {
      type: "file",
      accept: ".json,application/json",
      hidden: true,
    })
    file.addEventListener("change", async () => {
      const chosen = file.files?.[0]
      if (!chosen) return
      this.setScope("style")
      this.replace(await chosen.text())
      this.say(`Opened ${chosen.name}. Apply to draw it.`)
      file.value = ""
    })
    this.scopeSelect.addEventListener("change", () => {
      const value = this.scopeSelect.value
      this.scope = value === "style" ? "style" : { layer: value }
      this.load(true)
    })
    const button = (label: string, title: string, onclick: () => void) =>
      h("button", { type: "button", title, onclick }, label)
    this.view = new EditorView({
      extensions: [
        Prec.high(
          keymap.of([
            { key: "Mod-Enter", run: this.applyCommand },
            {
              key: "Mod-s",
              run: this.applyCommand,
              preventDefault: true,
            },
          ]),
        ),
        basicSetup,
        json(),
        linter((view) => this.lint(view), { delay: 300 }),
        lintGutter(),
        oneDark,
        EditorView.theme({
          "&": {
            height: "100%",
            fontSize: "12px",
            backgroundColor: "#1a1a1a",
          },
          ".cm-gutters": { backgroundColor: "#1a1a1a" },
          ".cm-scroller": {
            fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
          },
        }),
        EditorView.updateListener.of((update) => {
          if (update.docChanged) this.showDirty()
        }),
      ],
    })
    this.element = h(
      "div",
      { class: "json-editor" },
      h(
        "div",
        { class: "toolbar" },
        this.scopeSelect,
        button(
          "Apply",
          "Draw this JSON (⌘/Ctrl+Enter)",
          () => void this.apply(),
        ),
        button("Revert", "Back to the style as drawn", () => this.load(true)),
        button("Format", "Reformat", () => this.format()),
        button("Open…", "Load a style file", () => file.click()),
        button("Save", "Download as a file", () => this.download()),
        file,
      ),
      h("div", { class: "cm-host" }, this.view.dom),
      this.status,
    )
  }

  /** A CodeMirror command: apply, and say the key was handled. */
  private readonly applyCommand = (): boolean => {
    void this.apply()
    return true
  }

  get dirty(): boolean {
    return this.view.state.doc.toString() !== this.loaded
  }

  /** Edit `id`, or the whole style. */
  setScope(scope: JsonScope): void {
    this.scope = scope
    this.syncScopeOptions()
    this.load(true)
  }

  /** The style changed elsewhere; reload when shown, unless there are edits. */
  invalidate(visible: boolean): void {
    this.stale = true
    if (visible) this.load(false)
  }

  /** Called when the panel is shown. */
  shown(): void {
    this.syncScopeOptions()
    if (this.stale) this.load(false)
    requestAnimationFrame(() => this.view.requestMeasure())
  }

  private syncScopeOptions(): void {
    const id = this.scope === "style" ? undefined : this.scope.layer
    this.scopeSelect.replaceChildren(
      h("option", { value: "style", selected: !id }, "Whole style"),
      ...(id
        ? [h("option", { value: id, selected: true }, `Layer “${id}”`)]
        : []),
    )
  }

  private current(): unknown {
    const style = this.host.style()
    if (this.scope === "style") return style
    const { layer } = this.scope
    return style.layers.find((l) => l.id === layer)
  }

  private load(force: boolean): void {
    if (!force && this.dirty) {
      this.say("The style changed. Revert to load it; Apply keeps your text.")
      return
    }
    const value = this.current()
    if (value === undefined) {
      this.setScope("style")
      return
    }
    this.replace(pretty(value), !force)
    this.loaded = this.view.state.doc.toString()
    this.stale = false
    this.showDirty()
    if (force) this.say("")
  }

  /**
   * Replaces the text. `keepPlace` keeps the cursor and scroll position (a
   * reload after edits elsewhere); otherwise it starts at the top.
   */
  private replace(text: string, keepPlace = false): void {
    const { scrollDOM } = this.view
    const scroll = scrollDOM.scrollTop
    const cursor = Math.min(this.view.state.selection.main.head, text.length)
    this.view.dispatch({
      changes: { from: 0, to: this.view.state.doc.length, insert: text },
      selection: { anchor: keepPlace ? cursor : 0 },
    })
    scrollDOM.scrollTop = keepPlace ? scroll : 0
  }

  private format(): void {
    try {
      this.replace(pretty(JSON.parse(this.view.state.doc.toString())))
    } catch (error) {
      this.say(`Can't format: ${String(error)}`, true)
    }
  }

  private download(): void {
    const text = this.view.state.doc.toString()
    const name =
      this.scope === "style"
        ? `${(this.host.style().name ?? "style").replace(/\W+/g, "-")}.json`
        : `${this.scope.layer.replace(/\W+/g, "-")}.json`
    const url = URL.createObjectURL(
      new Blob([text], { type: "application/json" }),
    )
    h("a", { href: url, download: name }).click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }

  private async apply(): Promise<void> {
    let value: unknown
    try {
      value = JSON.parse(this.view.state.doc.toString())
    } catch (error) {
      this.say(`Not valid JSON: ${String(error)}`, true)
      return
    }
    const errors = this.validate(this.view.state, value).filter(
      (d) => d.severity === "error",
    )
    if (errors.length) {
      this.say(
        `${errors.length} error${errors.length > 1 ? "s" : ""}; not applied.`,
        true,
      )
      forceLinting(this.view)
      return
    }
    this.say("Applying…")
    try {
      await this.host.apply(this.scope, value)
    } catch (error) {
      const messages = String((error as Error).message ?? error).split("\n")
      this.view.dispatch(
        setDiagnostics(
          this.view.state,
          diagnose(this.view.state, messages, "error"),
        ),
      )
      this.say("The renderer rejected it; see the marked lines.", true)
      return
    }
    if (
      this.scope !== "style" &&
      value &&
      typeof value === "object" &&
      "id" in value
    )
      this.scope = { layer: String((value as Layer).id) }
    this.syncScopeOptions()
    this.loaded = this.view.state.doc.toString()
    this.stale = false
    this.say("Applied.")
  }

  private lint(view: EditorView): Diagnostic[] {
    const syntax = jsonParseLinter()(view)
    if (syntax.length) return syntax
    return this.validate(view.state, JSON.parse(view.state.doc.toString()))
  }

  /** MapLibre's validation, plus notes on layers this renderer skips. */
  private validate(state: EditorState, value: unknown): Diagnostic[] {
    if (!value || typeof value !== "object")
      return [
        { from: 0, to: 1, severity: "error", message: "Expected an object" },
      ]
    if (this.scope === "style") {
      const style = value as VectorStyle
      const errors = validateStyleMin(
        style as Parameters<typeof validateStyleMin>[0],
      ).map((e) => e.message)
      const source =
        Array.isArray(style.layers) && style.sources
          ? vectorSourceOf(style)
          : undefined
      const notes = Array.isArray(style.layers)
        ? style.layers.flatMap((layer, i) => {
            const drawn =
              layer && typeof layer === "object"
                ? drawnAs(layer, source)
                : undefined
            return drawn?.reason
              ? [
                  `layers[${i}].type: Not drawn by cesium-vector-tiles: ${drawn.reason}`,
                ]
              : []
          })
        : []
      return [
        ...diagnose(state, errors, "error"),
        ...diagnose(state, notes, "info"),
      ]
    }
    // One layer: validate it inside the style, in its place.
    const style = this.host.style()
    const id = this.scope.layer
    const index = style.layers.findIndex((l) => l.id === id)
    const layers = [...style.layers]
    layers.splice(
      index < 0 ? layers.length : index,
      index < 0 ? 0 : 1,
      value as Layer,
    )
    const at = index < 0 ? layers.length - 1 : index
    const errors = validateStyleMin({ ...style, layers } as Parameters<
      typeof validateStyleMin
    >[0]).map((e) => e.message)
    const notes = [] as string[]
    const drawn = drawnAs(value as Layer, vectorSourceOf(style))
    if (drawn.reason)
      notes.push(`type: Not drawn by cesium-vector-tiles: ${drawn.reason}`)
    return [
      ...diagnose(state, errors, "error", ["layers", at]),
      ...diagnose(state, notes, "info"),
    ]
  }

  private showDirty(): void {
    this.element.classList.toggle("dirty", this.dirty)
  }

  private say(message: string, error = false): void {
    this.status.textContent = message
    this.status.classList.toggle("error", error)
  }
}
