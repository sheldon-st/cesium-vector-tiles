import assert from "node:assert/strict"
import { test } from "node:test"
import { tilesInView } from "../src/basemap-labels.ts"

test("lists the source tiles under a view, nearest the centre first", () => {
  // Central London at z13 spans three columns and two rows.
  const tiles = tilesInView([-0.15, 51.49, -0.05, 51.53], 13)
  assert.deepEqual(tiles.map(({ x, y }) => `${x}/${y}`).sort(), [
    "4092/2723",
    "4092/2724",
    "4093/2723",
    "4093/2724",
    "4094/2723",
    "4094/2724",
  ])
  assert.ok(tiles.every((t) => t.z === 13))
  assert.equal(tiles[0].x, 4093, "the centre column comes first")
})

test("wraps across the antimeridian and caps a huge view", () => {
  const across = tilesInView([170, -10, -170, 10], 3)
  const xs = new Set(across.map((t) => t.x))
  assert.ok(xs.has(7) && xs.has(0), "both sides of 180°")
  assert.ok(across.every((t) => t.x >= 0 && t.x < 8))
  assert.equal(tilesInView([-180, -85, 180, 85], 10).length, 24)
})
