/**
 * What a style edit invalidates, worked out on the main thread without the
 * style-spec library: painted tiles (background, fill, line layers), labels
 * (symbol layers, fonts), or the source itself.
 */
import type { StateRefs } from "./style.ts"
import type { VectorStyle } from "./types.ts"

export interface StyleChange {
  /** Painted tiles look different: repaint them. */
  tiles: boolean
  /** Labels look different: fetch them again. */
  labels: boolean
  /** The tiles come from elsewhere: nothing decoded can be reused. */
  source: boolean
}

export const NO_CHANGE: Readonly<StyleChange> = {
  tiles: false,
  labels: false,
  source: false,
}

type Layer = VectorStyle["layers"][number]

/** The style's `state` defaults, then `overrides`. */
export function initialState(
  style: VectorStyle,
  overrides: Readonly<Record<string, unknown>> = {},
): Record<string, unknown> {
  const state: Record<string, unknown> = {}
  for (const [key, spec] of Object.entries(style.state ?? {}))
    state[key] = (spec as { default?: unknown }).default
  return Object.assign(state, overrides)
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

function kindOf(layer: Layer): "tiles" | "labels" {
  return layer.type === "symbol" ? "labels" : "tiles"
}

/** The ids of `layers` drawn by `kind`, in order. */
function order(layers: readonly Layer[], kind: "tiles" | "labels"): string[] {
  return layers.filter((layer) => kindOf(layer) === kind).map((l) => l.id)
}

/** What changes between two versions of a style. */
export function styleChange(prev: VectorStyle, next: VectorStyle): StyleChange {
  if (!same(prev.sources, next.sources))
    return { tiles: true, labels: true, source: true }
  const change = { ...NO_CHANGE }
  // Defaults for global state can change any layer reading it.
  if (!same(prev.state, next.state))
    return { ...change, tiles: true, labels: true }
  if (!same(prev["font-faces"], next["font-faces"])) change.labels = true
  const before = new Map(prev.layers.map((layer) => [layer.id, layer]))
  const after = new Map(next.layers.map((layer) => [layer.id, layer]))
  for (const id of new Set([...before.keys(), ...after.keys()])) {
    const a = before.get(id)
    const b = after.get(id)
    if (a && b && same(a, b)) continue
    for (const layer of [a, b]) if (layer) change[kindOf(layer)] = true
  }
  // Draw order (tiles) and placement priority (labels) follow layer order.
  if (!same(order(prev.layers, "tiles"), order(next.layers, "tiles")))
    change.tiles = true
  if (!same(order(prev.layers, "labels"), order(next.layers, "labels")))
    change.labels = true
  return change
}

/** What changes when global state goes from `prev` to `next`. */
export function stateChange(
  refs: StateRefs,
  prev: Record<string, unknown>,
  next: Record<string, unknown>,
): StyleChange {
  const change = { ...NO_CHANGE }
  for (const key of new Set([...Object.keys(prev), ...Object.keys(next)])) {
    if (same(prev[key], next[key])) continue
    const ref = refs[key]
    if (ref?.tiles) change.tiles = true
    if (ref?.labels) change.labels = true
  }
  return change
}
