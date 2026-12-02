import assert from "node:assert/strict"
import { test } from "node:test"
import { cssFont } from "../src/core/fonts.ts"
import { extractLabels } from "../src/core/labels.ts"
import { decodeTile } from "../src/core/mvt.ts"
import { compileStyle } from "../src/core/style.ts"
import { encodeGeometry, encodeTile } from "./fixtures.mjs"

// 7 px per character, so widths are predictable.
const measure = (_font, text) => text.length * 7

const style = {
  version: 8,
  sources: { s: { type: "vector", tiles: ["https://t/{z}/{x}/{y}.mvt"] } },
  layers: [
    {
      id: "towns",
      type: "symbol",
      source: "s",
      "source-layer": "places",
      filter: ["==", ["get", "kind"], "town"],
      layout: {
        "text-field": ["get", "name"],
        "text-font": ["Montserrat SemiBold Italic", "Open Sans Bold"],
        "text-size": {
          stops: [
            [10, 10],
            [14, 14],
          ],
        },
        "text-transform": "uppercase",
        "text-max-width": 10,
        "text-offset": [0, 1],
        "text-anchor": "top",
      },
      paint: {
        "text-color": "#334455",
        "text-halo-color": "#ffffff",
        "text-halo-width": 2,
      },
    },
    {
      id: "roads",
      type: "symbol",
      source: "s",
      "source-layer": "roads",
      layout: { "text-field": "{name}", "symbol-placement": "line" },
    },
    {
      id: "dots",
      type: "symbol",
      source: "s",
      "source-layer": "places",
      layout: { "icon-image": "dot" },
    },
  ],
}

const tile = decodeTile(
  encodeTile([
    {
      name: "places",
      features: [
        {
          type: 1,
          geometry: encodeGeometry([[[2048, 2048]]]),
          properties: { kind: "town", name: "Little Snoring on the Marsh" },
        },
        {
          type: 1,
          geometry: encodeGeometry([[[100, 100]]]),
          properties: { kind: "village", name: "Nowhere" },
        },
        {
          // A neighbour's label in this tile's buffer: not ours to place.
          type: 1,
          geometry: encodeGeometry([[[-20, 50]]]),
          properties: { kind: "town", name: "Elsewhere" },
        },
      ],
    },
    {
      name: "roads",
      features: [
        {
          type: 2,
          geometry: encodeGeometry([
            [
              [0, 0],
              [100, 100],
            ],
          ]),
          properties: { name: "High Street" },
        },
      ],
    },
  ]),
)

test("icon-only symbols are left out quietly; text symbols are compiled", () => {
  const compiled = compileStyle(style)
  assert.deepEqual(
    compiled.symbols.map((s) => [s.id, s.placement]),
    [
      ["towns", "point"],
      ["roads", "line"],
    ],
  )
  assert.deepEqual(compiled.skipped, [])
  assert.ok(compiled.sourceLayers.has("places"))
})

test("resolves a point label's text, font, colours, wrapping and position", () => {
  const { symbols } = compileStyle(style)
  const all = extractLabels(symbols, tile, { z: 1, x: 1, y: 0 }, 12, measure)
  const [label, ...rest] = all.filter((c) => !c.line)
  assert.equal(rest.length, 0, "filtered and buffer labels are skipped")
  const roads = all.filter((c) => c.line)
  assert.ok(roads.length > 0, "the road name repeats along its line")
  assert.ok(roads.every((c) => c.text === "High Street" && c.layer === 1))
  assert.equal(label.text, "LITTLE SNORING ON\nTHE MARSH")
  assert.equal(label.size, 12)
  assert.equal(
    label.font,
    'italic 600 12px "Montserrat", "Open Sans", system-ui, sans-serif',
  )
  assert.equal(label.color, "rgba(51,68,85,1)")
  assert.equal(label.haloColor, "rgba(255,255,255,1)")
  assert.equal(label.anchor, "top")
  assert.deepEqual([label.offsetX, label.offsetY], [0, 12])
  assert.equal(label.width, "LITTLE SNORING ON".length * 7)
  assert.equal(label.height, 2 * 1.2 * 12)
  // Centre of tile 1/1/0: lon 90, lat ≈ 66.51.
  assert.ok(Math.abs(label.lon - 90) < 1e-9)
  assert.ok(Math.abs(label.lat - 66.5132604) < 1e-6)
  assert.equal(label.layer, 0)
})

test("layer zoom ranges use the camera zoom", () => {
  const ranged = {
    ...style,
    layers: [{ ...style.layers[0], minzoom: 13 }],
  }
  const { symbols } = compileStyle(ranged)
  assert.equal(
    extractLabels(symbols, tile, { z: 1, x: 1, y: 0 }, 12.9, measure).length,
    0,
  )
  assert.equal(
    extractLabels(symbols, tile, { z: 1, x: 1, y: 0 }, 13, measure).length,
    1,
  )
})

test("cssFont maps MapLibre font stacks to CSS", () => {
  assert.equal(
    cssFont(["Open Sans Regular"], 11),
    '400 11px "Open Sans", system-ui, sans-serif',
  )
  assert.equal(
    cssFont(["Noto Sans CJK JP Regular"], 13.25),
    '400 13.3px "Noto Sans CJK JP", system-ui, sans-serif',
  )
  assert.equal(
    cssFont(["Montserrat Medium"], 10),
    '500 10px "Montserrat", system-ui, sans-serif',
  )
})
