import assert from "node:assert/strict"
import { test } from "node:test"
import { compileStyle } from "../src/core/style.ts"
import {
  initialState,
  stateChange,
  styleChange,
} from "../src/core/style-change.ts"

const base = {
  version: 8,
  sources: { s: { type: "vector", tiles: ["https://t/{z}/{x}/{y}.pbf"] } },
  layers: [
    { id: "bg", type: "background", paint: { "background-color": "#fff" } },
    {
      id: "water",
      type: "fill",
      source: "s",
      "source-layer": "water",
      paint: { "fill-color": "#9cf" },
    },
    {
      id: "places",
      type: "symbol",
      source: "s",
      "source-layer": "places",
      layout: { "text-field": "{name}" },
    },
  ],
}

const withLayer = (id, change) => ({
  ...base,
  layers: base.layers.map((layer) =>
    layer.id === id ? { ...layer, ...change } : layer,
  ),
})

test("a paint edit repaints tiles; a symbol edit refreshes labels only", () => {
  assert.deepEqual(
    styleChange(base, withLayer("water", { paint: { "fill-color": "#00f" } })),
    { tiles: true, labels: false, source: false },
  )
  assert.deepEqual(
    styleChange(base, withLayer("places", { paint: { "text-color": "#f00" } })),
    { tiles: false, labels: true, source: false },
  )
  assert.deepEqual(styleChange(base, structuredClone(base)), {
    tiles: false,
    labels: false,
    source: false,
  })
})

test("adding, removing and reordering layers count for their kind", () => {
  const removed = { ...base, layers: base.layers.slice(0, 2) }
  assert.deepEqual(styleChange(base, removed), {
    tiles: false,
    labels: true,
    source: false,
  })
  const swapped = {
    ...base,
    layers: [base.layers[1], base.layers[0], base.layers[2]],
  }
  assert.equal(styleChange(base, swapped).tiles, true)
  assert.equal(styleChange(base, swapped).labels, false)
})

test("a new source or new state defaults redraw everything", () => {
  const moved = {
    ...base,
    sources: { s: { type: "vector", tiles: ["https://u/{z}/{x}/{y}.pbf"] } },
  }
  assert.deepEqual(styleChange(base, moved), {
    tiles: true,
    labels: true,
    source: true,
  })
  const stated = { ...base, state: { lang: { default: "en" } } }
  assert.equal(styleChange(base, stated).tiles, true)
  assert.equal(styleChange(base, stated).labels, true)
})

test("global state: defaults, overrides, and what a change touches", () => {
  const style = {
    ...base,
    state: { lang: { default: "en" }, water: { default: "#9cf" } },
  }
  assert.deepEqual(initialState(style, { lang: "de" }), {
    lang: "de",
    water: "#9cf",
  })
  const refs = { lang: { tiles: false, labels: true } }
  assert.deepEqual(stateChange(refs, { lang: "en" }, { lang: "de" }), {
    tiles: false,
    labels: true,
    source: false,
  })
  assert.deepEqual(stateChange(refs, { lang: "en" }, { lang: "en" }), {
    tiles: false,
    labels: false,
    source: false,
  })
})

test("compiled expressions read global state live and report what reads it", () => {
  const style = {
    ...base,
    state: { water: { default: "#9cf" }, showPlaces: { default: true } },
    layers: [
      base.layers[0],
      {
        ...base.layers[1],
        paint: { "fill-color": ["global-state", "water"] },
      },
      {
        ...base.layers[2],
        layout: {
          ...base.layers[2].layout,
          visibility: [
            "case",
            ["global-state", "showPlaces"],
            "visible",
            "none",
          ],
        },
      },
    ],
  }
  const state = initialState(style)
  const compiled = compileStyle(style, { source: "s", state })
  assert.deepEqual(compiled.stateRefs, {
    water: { tiles: true, labels: false },
    showPlaces: { tiles: false, labels: true },
  })
  const [, water] = compiled.layers
  const [places] = compiled.symbols
  assert.equal(
    String(water.paint["fill-color"].value(10)),
    "rgba(153,204,255,1)",
  )
  assert.equal(places.visible(), true)
  state.water = "#000"
  state.showPlaces = false
  assert.equal(String(water.paint["fill-color"].value(10)), "rgba(0,0,0,1)")
  assert.equal(places.visible(), false)
})

test("layers of other sources are skipped with the reason", () => {
  const style = {
    ...base,
    sources: {
      ...base.sources,
      hills: { type: "raster", tiles: ["https://h/{z}/{x}/{y}.png"] },
    },
    layers: [
      ...base.layers,
      { id: "hillshade", type: "raster", source: "hills" },
    ],
  }
  const compiled = compileStyle(style, { source: "s" })
  assert.deepEqual(compiled.skipped, [
    { id: "hillshade", reason: 'raster source "hills"' },
  ])
})
