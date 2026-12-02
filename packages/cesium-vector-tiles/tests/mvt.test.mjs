import assert from "node:assert/strict"
import { test } from "node:test"
import {
  decodeTile,
  FlatGeometry,
  readFeature,
  TileReader,
} from "../src/core/mvt.ts"
import { encodeGeometry, encodeTile } from "./fixtures.mjs"

const tile = encodeTile([
  {
    name: "roads",
    features: [
      {
        id: 2 ** 31 + 5,
        type: 2,
        geometry: encodeGeometry([
          [
            [1, 1],
            [5, 5],
            [9, 1],
          ],
          [
            [100, 100],
            [90, 200],
          ],
        ]),
        properties: {
          kind: "highway",
          lanes: 300,
          grade: { sint: -3 },
          width: { float: 1.5 },
          area: { double: 2.25 },
          tunnel: true,
        },
      },
    ],
  },
  {
    name: "unused",
    features: [{ type: 1, geometry: encodeGeometry([[[0, 0]]]) }],
  },
  {
    name: "water",
    extent: 512,
    features: [
      {
        type: 3,
        geometry: encodeGeometry(
          [
            [
              [0, 0],
              [10, 0],
              [10, 10],
              [0, 10],
            ],
            [
              [2, 2],
              [2, 8],
              [8, 8],
              [8, 2],
            ],
          ],
          { close: true },
        ),
        properties: { kind: "lake" },
      },
    ],
  },
])

test("indexes only the wanted layers, past unknown fields", () => {
  const decoded = decodeTile(tile, new Set(["roads", "water"]))
  assert.deepEqual([...decoded.layers.keys()], ["roads", "water"])
  assert.equal(decoded.layers.get("water").extent, 512)
  assert.equal(decoded.layers.get("roads").features.length, 2)
  assert.equal(decodeTile(tile).layers.size, 3)
})

test("reads ids, every value type and multi-byte varints", () => {
  const decoded = decodeTile(tile)
  const roads = decoded.layers.get("roads")
  const f = readFeature(decoded, roads, 0)
  assert.equal(f.id, 2 ** 31 + 5)
  assert.equal(f.type, 2)
  assert.deepEqual(f.properties, {
    kind: "highway",
    lanes: 300,
    grade: -3,
    width: 1.5,
    area: 2.25,
    tunnel: true,
  })
})

test("decodes lines into flat parts with bounds", () => {
  const decoded = decodeTile(tile)
  const roads = decoded.layers.get("roads")
  const g = new FlatGeometry().read(decoded, readFeature(decoded, roads, 0))
  assert.equal(g.parts, 2)
  assert.deepEqual(
    [...g.coords.subarray(0, g.ends[1])],
    [1, 1, 5, 5, 9, 1, 100, 100, 90, 200],
  )
  assert.deepEqual([g.ends[0], g.ends[1]], [6, 10])
  assert.deepEqual([g.minX, g.minY, g.maxX, g.maxY], [1, 1, 100, 200])
})

test("decodes polygons with holes; ClosePath adds no vertex", () => {
  const decoded = decodeTile(tile)
  const water = decoded.layers.get("water")
  const g = new FlatGeometry().read(decoded, readFeature(decoded, water, 0))
  assert.equal(g.parts, 2)
  assert.deepEqual([g.ends[0], g.ends[1]], [8, 16])
  assert.deepEqual([...g.coords.subarray(8, 10)], [2, 2])
})

test("the geometry buffer grows past its initial size", () => {
  const points = Array.from({ length: 5000 }, (_, i) => [i, i % 7])
  const big = encodeTile([
    { name: "l", features: [{ type: 2, geometry: encodeGeometry([points]) }] },
  ])
  const decoded = decodeTile(big)
  const layer = decoded.layers.get("l")
  const g = new FlatGeometry().read(decoded, readFeature(decoded, layer, 0))
  assert.equal(g.ends[0], 10000)
  assert.deepEqual([...g.coords.subarray(9998, 10000)], [4999, 4999 % 7])
})

test("skip moves past a length-delimited field including its length prefix", () => {
  // field 9 wire 2, length 200 (two-byte varint), payload, then a varint field
  const bytes = new Uint8Array([
    0x4a,
    0xc8,
    0x01,
    ...new Array(200).fill(7),
    0x08,
    0x2a,
  ])
  const reader = new TileReader(bytes)
  const tag = reader.varint()
  reader.skip(tag & 7)
  assert.equal(reader.varint(), 0x08)
  assert.equal(reader.varint(), 42)
})
