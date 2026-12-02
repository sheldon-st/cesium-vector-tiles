import { h, iconButton } from "./dom.ts"

/** A property's entry in the MapLibre style reference (`latest`). */
export interface PropertySpec {
  type: string
  default?: unknown
  minimum?: number
  maximum?: number
  units?: string
  doc?: string
  values?: Record<string, unknown> | unknown[]
  expression?: { interpolated?: boolean; parameters?: string[] }
}

const probe = document.createElement("canvas").getContext("2d")

/** A CSS colour as #rrggbb plus alpha, or undefined if it isn't one. */
function parseColor(
  value: unknown,
): { hex: string; alpha: number } | undefined {
  if (typeof value !== "string" || !probe) return undefined
  probe.fillStyle = "#010203"
  probe.fillStyle = value
  const parsed = String(probe.fillStyle)
  if (parsed === "#010203" && value.trim().toLowerCase() !== "#010203")
    return undefined
  if (parsed.startsWith("#")) return { hex: parsed, alpha: 1 }
  const parts = parsed.match(/[\d.]+/g)?.map(Number)
  if (!parts || parts.length < 3) return undefined
  const hex = `#${parts
    .slice(0, 3)
    .map((c) => Math.round(c).toString(16).padStart(2, "0"))
    .join("")}`
  return { hex, alpha: parts[3] ?? 1 }
}

/** The first colour in a value: a literal, or one inside an expression. */
export function firstColor(value: unknown): string | undefined {
  if (typeof value === "string") return parseColor(value) ? value : undefined
  if (Array.isArray(value))
    for (const item of value) {
      const found = firstColor(item)
      if (found) return found
    }
  if (value && typeof value === "object" && "stops" in value)
    return firstColor((value as { stops: unknown }).stops)
  return undefined
}

function withAlpha(hex: string, alpha: number): string {
  if (alpha >= 1) return hex
  const [r, g, b] = [1, 3, 5].map((i) =>
    Number.parseInt(hex.slice(i, i + 2), 16),
  )
  return `rgba(${r}, ${g}, ${b}, ${alpha})`
}

const pretty = (value: unknown) => {
  const text = JSON.stringify(value, null, 2) ?? ""
  // Short values on one line.
  const flat = JSON.stringify(value) ?? ""
  return flat.length <= 60 ? flat : text
}

/** Rows for JSON text, counting long lines as they wrap. */
function rowsFor(text: string): number {
  const rows = text
    .split("\n")
    .reduce((sum, line) => sum + Math.max(1, Math.ceil(line.length / 44)), 0)
  return Math.min(12, rows)
}

/** Handlers a property row reports edits through. */
export interface Edits {
  /** A new value, while the user is still changing it (dragging). */
  input(value: unknown): void
  /** The change is complete: one undo step. */
  commit(): void
}

/**
 * A JSON text field. Parses on every keystroke (marking errors), applies on
 * blur or ⌘/Ctrl+Enter.
 */
export function jsonField(
  value: unknown,
  edits: Edits,
  options: { placeholder?: string; allowEmpty?: boolean } = {},
): HTMLTextAreaElement {
  const text = value === undefined ? "" : pretty(value)
  const field = h("textarea", {
    class: "json",
    spellcheck: false,
    placeholder: options.placeholder ?? "",
    value: text,
    rows: rowsFor(text),
  })
  let last = text
  const parse = (): { ok: boolean; value?: unknown } => {
    const source = field.value.trim()
    if (!source) return { ok: Boolean(options.allowEmpty), value: undefined }
    try {
      return { ok: true, value: JSON.parse(source) }
    } catch (error) {
      field.title = String(error)
      return { ok: false }
    }
  }
  const apply = () => {
    const parsed = parse()
    field.classList.toggle("invalid", !parsed.ok)
    if (!parsed.ok || field.value === last) return
    last = field.value
    edits.input(parsed.value)
    edits.commit()
  }
  field.addEventListener("input", () => {
    const { ok } = parse()
    field.classList.toggle("invalid", !ok)
    if (ok) field.title = ""
    field.rows = rowsFor(field.value)
  })
  field.addEventListener("change", apply)
  field.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
      event.preventDefault()
      apply()
    }
  })
  return field
}

function colorControl(value: string, edits: Edits): HTMLElement {
  const parsed = parseColor(value) ?? { hex: "#000000", alpha: 1 }
  const text = h("input", { type: "text", value, spellcheck: false })
  const picker = h("input", { type: "color", value: parsed.hex })
  picker.addEventListener("input", () => {
    // Keep the colour's transparency: the picker has none.
    const alpha = parseColor(text.value)?.alpha ?? 1
    text.value = withAlpha(picker.value, alpha)
    edits.input(text.value)
  })
  picker.addEventListener("change", () => edits.commit())
  text.addEventListener("change", () => {
    const color = parseColor(text.value)
    text.classList.toggle("invalid", !color)
    if (!color) return
    picker.value = color.hex
    edits.input(text.value)
    edits.commit()
  })
  return h("div", { class: "color" }, picker, text)
}

function stepFor(spec: PropertySpec): number {
  if (spec.maximum !== undefined && spec.maximum <= 1) return 0.05
  if (spec.type === "number" && typeof spec.default === "number")
    return Math.abs(spec.default) < 4 ? 0.1 : 1
  return 0.1
}

function numberControl(
  value: number,
  spec: PropertySpec,
  edits: Edits,
): HTMLElement {
  const step = stepFor(spec)
  const number = h("input", {
    type: "number",
    value: String(value),
    step: String(step),
    min: spec.minimum === undefined ? undefined : String(spec.minimum),
    max: spec.maximum === undefined ? undefined : String(spec.maximum),
  })
  number.addEventListener("input", () => {
    if (number.value !== "" && number.validity.valid)
      edits.input(Number(number.value))
  })
  number.addEventListener("change", () => edits.commit())
  if (spec.minimum === undefined || spec.maximum === undefined) return number
  const range = h("input", {
    type: "range",
    value: String(value),
    step: String(step),
    min: String(spec.minimum),
    max: String(spec.maximum),
  })
  range.addEventListener("input", () => {
    number.value = range.value
    edits.input(Number(range.value))
  })
  range.addEventListener("change", () => edits.commit())
  number.addEventListener("input", () => {
    range.value = number.value
  })
  return h("div", { class: "range" }, range, number)
}

function enumValues(spec: PropertySpec): string[] {
  if (Array.isArray(spec.values)) return spec.values.map(String)
  return Object.keys(spec.values ?? {})
}

/** The control for a literal value, or undefined if it needs JSON. */
function literalControl(
  value: unknown,
  spec: PropertySpec,
  edits: Edits,
): HTMLElement | undefined {
  if (spec.type === "color" && typeof value === "string")
    return colorControl(value, edits)
  if (spec.type === "number" && typeof value === "number")
    return numberControl(value, spec, edits)
  if (spec.type === "boolean" && typeof value === "boolean") {
    const box = h("input", { type: "checkbox", checked: value })
    box.addEventListener("change", () => {
      edits.input(box.checked)
      edits.commit()
    })
    return box
  }
  if (spec.type === "enum" && typeof value === "string") {
    const select = h(
      "select",
      {},
      ...enumValues(spec).map((v) =>
        h("option", { value: v, selected: v === value }, v),
      ),
    )
    select.addEventListener("change", () => {
      edits.input(select.value)
      edits.commit()
    })
    return select
  }
  if (
    (spec.type === "string" || spec.type === "formatted") &&
    typeof value === "string"
  ) {
    const text = h("input", { type: "text", value, spellcheck: false })
    text.addEventListener("change", () => {
      edits.input(text.value)
      edits.commit()
    })
    return text
  }
  return undefined
}

/** A starting value for a property that isn't set yet. */
export function initialValue(spec: PropertySpec): unknown {
  if (spec.default !== undefined) return structuredClone(spec.default)
  switch (spec.type) {
    case "color":
      return "#000000"
    case "number":
      return spec.minimum ?? 0
    case "boolean":
      return false
    case "enum":
      return enumValues(spec)[0]
    case "string":
    case "formatted":
      return ""
    default:
      return []
  }
}

function describe(name: string, spec: PropertySpec): string {
  const parts = [spec.doc ?? name]
  if (spec.units) parts.push(`Units: ${spec.units}.`)
  if (spec.default !== undefined)
    parts.push(`Default: ${JSON.stringify(spec.default)}.`)
  if (spec.expression?.parameters?.includes("zoom"))
    parts.push("Can vary with zoom.")
  return parts.join("\n")
}

/**
 * One property: its name, a control for its value (literals get a picker,
 * expressions and arrays a JSON field), a JSON toggle and a remove button.
 */
export function propertyRow(
  name: string,
  spec: PropertySpec,
  value: unknown,
  edits: Edits & { remove(): void },
): HTMLElement {
  const row = h("div", { class: "prop" })
  const label = h("label", { title: describe(name, spec) }, name)
  const slot = h("div", { class: "control" })
  let asJson = false
  let current = value
  const tracked: Edits = {
    input(next) {
      current = next
      edits.input(next)
    },
    commit: () => edits.commit(),
  }
  const render = () => {
    const literal = asJson ? undefined : literalControl(current, spec, tracked)
    slot.replaceChildren(literal ?? jsonField(current, tracked))
    toggle.classList.toggle("on", !literal)
  }
  const toggle = iconButton("{ }", "Edit as JSON (expressions)", () => {
    asJson = !asJson
    render()
  })
  render()
  row.append(
    label,
    slot,
    toggle,
    iconButton("×", "Remove (use the default)", edits.remove),
  )
  return row
}
