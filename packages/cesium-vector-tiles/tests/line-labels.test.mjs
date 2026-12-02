import assert from "node:assert/strict"
import { test } from "node:test"
import { extractLabels } from "../src/core/labels.ts"
import { lineAnchors } from "../src/core/line-labels.ts"
import { decodeTile } from "../src/core/mvt.ts"
import { compileStyle } from "../src/core/style.ts"
import { encodeGeometry, encodeTile } from "./fixtures.mjs"

// A straight line 1000 units long along x, then 1000 more along y.
const bent = [0, 0, 1000, 0, 1000, 1000]

test("repeats every spacing, starting half a spacing in, with room for the text", () => {
  const anchors = lineAnchors(bent, 0, bent.length, {
    spacing: 400,
    halfLength: 100,
    center: false,
  })
  // 200, 600, 1000, 1400, 1800 along the line.
  assert.deepEqual(
    anchors.map((a) => [Math.round(a.x), Math.round(a.y)]),
    [
      [200, 0],
      [600, 0],
      [1000, 0],
      [1000, 400],
      [1000, 800],
    ],
  )
  // The path is centred on the anchor and keeps the corner it crosses.
  assert.deepEqual(anchors[2].path, [900, 0, 1000, 0, 1000, 100])
})

test("a line too short for the text gets nothing; line-center gets one at the middle", () => {
  assert.deepEqual(
    lineAnchors([0, 0, 50, 0], 0, 4, {
      spacing: 10,
      halfLength: 30,
      center: false,
    }),
    [],
  )
  const [middle, ...rest] = lineAnchors(bent, 0, bent.length, {
    spacing: 400,
    halfLength: 100,
    center: true,
  })
  assert.equal(rest.length, 0)
  assert.deepEqual([middle.x, middle.y], [1000, 0])
})

test("extraction gives road names their glyphs, letter spacing and line", () => {
  const style = {
    version: 8,
    sources: { s: { type: "vector", tiles: ["https://t/{z}/{x}/{y}.mvt"] } },
    layers: [
      {
        id: "roadname",
        type: "symbol",
        source: "s",
        "source-layer": "roads",
        layout: {
          "symbol-placement": "line",
          "text-field": ["get", "name"],
          "text-size": 10,
          "text-letter-spacing": 0.1,
          "symbol-spacing": 10000,
        },
      },
    ],
  }
  const tile = decodeTile(
    encodeTile([
      {
        name: "roads",
        features: [
          {
            type: 2,
            geometry: encodeGeometry([
              [
                [0, 2048],
                [4096, 2048],
              ],
            ]),
            properties: { name: "Strand" },
          },
        ],
      },
    ]),
  )
  const { symbols } = compileStyle(style)
  // z14 tile seen at camera zoom 14: 512 px across 4096 units.
  const [label, ...rest] = extractLabels(
    symbols,
    tile,
    { z: 14, x: 8191, y: 5448 },
    14,
    (_font, text) => text.length * 6,
  )
  assert.equal(rest.length, 0, "one anchor at the middle of a short road")
  assert.equal(label.text, "Strand")
  assert.deepEqual(label.line.chars, ["S", "t", "r", "a", "n", "d"])
  assert.deepEqual(label.line.advances, [7, 7, 7, 7, 7, 7])
  assert.ok(Math.abs(label.line.maxAngle - Math.PI / 4) < 1e-12)
  assert.equal(label.line.spacing, 10000, "symbol-spacing, in CSS pixels")
  // Centred on the anchor: an even number of lon/lat pairs, anchor in the middle.
  const path = label.line.path
  assert.equal(path.length, 4)
  assert.ok(path[0] < label.lon && label.lon < path[2])
})
