import assert from "node:assert/strict"
import { test } from "node:test"
import { CollisionGrid, RepeatGuard } from "../src/declutter.ts"

test("the same text isn't repeated within its spacing; other texts are free", () => {
  const guard = new RepeatGuard()
  guard.add("River Thames", 100, 100)
  assert.equal(guard.near("River Thames", 300, 100, 250), true)
  assert.equal(guard.near("River Thames", 400, 100, 250), false)
  assert.equal(guard.near("Thames", 110, 100, 250), false)
  guard.add("River Thames", 400, 100)
  assert.equal(guard.near("River Thames", 520, 100, 250), true)
})

test("a multi-box label is placed whole or not at all", () => {
  const grid = new CollisionGrid(200, 100)
  assert.equal(grid.place(0, 0, 20, 20), true)
  // The second box collides, so neither box is claimed.
  assert.equal(
    grid.placeAll([
      [100, 50, 10, 10],
      [5, 5, 10, 10],
    ]),
    false,
  )
  assert.equal(grid.place(100, 50, 10, 10), true)
  assert.equal(grid.place(0, 0, 5, 5, { allowOverlap: true }), true)
})
