import assert from "node:assert/strict"
import { test } from "node:test"
import { cssColor } from "../src/core/render.ts"
import { compileStyle } from "../src/core/style.ts"
import { sourceWindow, tileUrl } from "../src/core/tile-math.ts"

const style = {
  version: 8,
  sources: { s: { type: "vector", tiles: ["https://t/{z}/{x}/{y}.mvt"] } },
  layers: [
    { id: "bg", type: "background", paint: { "background-color": "#fafaf8" } },
    {
      id: "water",
      type: "fill",
      source: "s",
      "source-layer": "water",
      filter: ["==", ["get", "kind"], "lake"],
      paint: {
        "fill-color": "rgba(0, 0, 255, 0.5)",
        "fill-translate": {
          stops: [
            [0, [0, 2]],
            [14, [0, 1]],
          ],
        },
      },
    },
    {
      id: "roads",
      type: "line",
      source: "s",
      "source-layer": "roads",
      minzoom: 5,
      layout: { "line-cap": "round" },
      paint: {
        "line-width": {
          stops: [
            [10, 1],
            [14, 5],
          ],
        },
        "line-color": ["match", ["get", "kind"], "highway", "#f00", "#999"],
      },
    },
    { id: "labels", type: "symbol", source: "s", "source-layer": "places" },
    { id: "dots", type: "circle", source: "s", "source-layer": "pois" },
    {
      id: "hidden",
      type: "fill",
      source: "s",
      "source-layer": "parks",
      layout: { visibility: "none" },
    },
    {
      id: "hatch",
      type: "fill",
      source: "s",
      "source-layer": "parks",
      paint: { "fill-pattern": "hatch" },
    },
  ],
}

test("compiles paint layers, skips symbols and lists what it cannot draw", () => {
  const compiled = compileStyle(style)
  assert.deepEqual(
    compiled.layers.map((l) => l.id),
    ["bg", "water", "roads"],
  )
  assert.deepEqual([...compiled.sourceLayers].sort(), ["roads", "water"])
  assert.deepEqual(compiled.skipped, [
    { id: "dots", reason: "circle layers" },
    { id: "hatch", reason: "patterns" },
  ])
})

test("evaluates filters and zoom- and data-driven values like MapLibre", () => {
  const [, water, roads] = compileStyle(style).layers
  const lake = { type: 3, properties: { kind: "lake" } }
  assert.equal(water.filter(10, lake), true)
  assert.equal(
    water.filter(10, { type: 3, properties: { kind: "sea" } }),
    false,
  )
  assert.equal(roads.minZoom, 5)
  assert.equal(roads.paint["line-width"].featureFree, true)
  assert.equal(roads.paint["line-width"].value(12), 3)
  assert.equal(roads.paint["line-color"].featureFree, false)
  const red = roads.paint["line-color"].value(12, {
    type: 2,
    properties: { kind: "highway" },
  })
  assert.equal(cssColor(red), "rgba(255,0,0,1)")
  assert.deepEqual(water.paint["fill-translate"].value(14), [0, 1])
  assert.equal(roads.layout["line-cap"].value(12), "round")
  assert.equal(water.outline, false)
})

test("cssColor un-premultiplies and applies opacity; transparent draws nothing", () => {
  const [, water] = compileStyle(style).layers
  const color = water.paint["fill-color"].value(10, { type: 3, properties: {} })
  assert.equal(cssColor(color, 0.5), "rgba(0,0,255,0.25)")
  assert.equal(cssColor(color, 0), null)
  assert.equal(cssColor(undefined), null)
})

test("display tiles past the source's max zoom overzoom an ancestor", () => {
  assert.deepEqual(sourceWindow({ z: 12, x: 5, y: 9 }, 15), {
    source: { z: 12, x: 5, y: 9 },
    scale: 1,
    offsetX: 0,
    offsetY: 0,
  })
  assert.deepEqual(sourceWindow({ z: 17, x: 8191, y: 4098 }, 15), {
    source: { z: 15, x: 2047, y: 1024 },
    scale: 4,
    offsetX: 3,
    offsetY: 2,
  })
  assert.equal(
    tileUrl("https://t/{z}/{x}/{y}.mvt", { z: 3, x: 1, y: 2 }),
    "https://t/3/1/2.mvt",
  )
})
