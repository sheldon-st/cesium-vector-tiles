import assert from "node:assert/strict"
import { test } from "node:test"
import { perpendicular } from "../src/line-label-glyphs.ts"
import { placeAlongLine } from "../src/line-placement.ts"

const close = (a, b) => Math.abs(a - b) < 1e-9

test("centres glyphs on the line, each at the middle of its advance", () => {
  const glyphs = placeAlongLine(
    [
      { x: 0, y: 0 },
      { x: 100, y: 0 },
    ],
    [10, 20, 10],
    Math.PI / 4,
  )
  assert.deepEqual(
    glyphs.map((g) => g.x),
    [35, 50, 65],
  )
  assert.ok(glyphs.every((g) => g.y === 0 && g.angle === 0 && g.segment === 0))
  assert.ok(close(glyphs[1].t, 0.5))
})

test("text on a line drawn right to left still reads left to right", () => {
  const glyphs = placeAlongLine(
    [
      { x: 100, y: 0 },
      { x: 0, y: 0 },
    ],
    [10, 10],
    Math.PI / 4,
  )
  assert.ok(glyphs[0].x < glyphs[1].x)
  assert.ok(close(glyphs[0].angle, 0))
  // Positions map back onto the original segment.
  assert.ok(close(glyphs[0].t, 0.55) && close(glyphs[1].t, 0.45))
})

test("follows a gentle bend but refuses a sharp one or a line too short", () => {
  const gentle = placeAlongLine(
    [
      { x: 0, y: 0 },
      { x: 50, y: 0 },
      { x: 100, y: 20 },
    ],
    [10, 10, 10, 10],
    Math.PI / 4,
  )
  assert.ok(gentle)
  const sharp = placeAlongLine(
    [
      { x: 0, y: 0 },
      { x: 50, y: 0 },
      { x: 50, y: 50 },
    ],
    [10, 10, 10, 10],
    Math.PI / 4,
  )
  assert.equal(sharp, null)
  const short = placeAlongLine(
    [
      { x: 0, y: 0 },
      { x: 15, y: 0 },
    ],
    [10, 10],
    Math.PI / 4,
  )
  assert.equal(short, null)
})

test("a positive offset moves text below a left-to-right line", () => {
  const [dx, dy] = perpendicular(0, 5)
  assert.ok(close(dx, 0) && close(dy, 5))
  const [ux, uy] = perpendicular(Math.PI / 2, -4)
  assert.ok(close(ux, 4) && close(uy, 0))
})
