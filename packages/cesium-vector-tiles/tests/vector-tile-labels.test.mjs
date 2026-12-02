import assert from "node:assert/strict"
import { test } from "node:test"
import { tilesInView } from "../src/vector-tile-labels.ts"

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

test("a tilted view lists tiles nearest its focus (the near ground) first", () => {
  // A long view north from south London; the camera looks from the south.
  const bounds = [-0.3, 51.3, 0.1, 51.7]
  const near = { lon: -0.1, lat: 51.35 }
  const [first] = tilesInView(bounds, 12, 6, near)
  const [centred] = tilesInView(bounds, 12, 6)
  // z12 rows 1358–1365 are in view; 51.35° is row 1364, the middle 1361/1362.
  assert.equal(first.y, 1364)
  assert.ok(centred.y === 1361 || centred.y === 1362)
})
