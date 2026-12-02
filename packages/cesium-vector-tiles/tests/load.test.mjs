import assert from "node:assert/strict"
import { afterEach, test } from "node:test"
import { cssFont, fontNames, fontTable } from "../src/core/fonts.ts"
import { loadVectorStyle } from "../src/core/load.ts"
import { resolveRequest } from "../src/core/request.ts"

const realFetch = globalThis.fetch
afterEach(() => {
  globalThis.fetch = realFetch
})

/** Serves `routes` (URL → JSON) and records each request. */
function serve(routes) {
  const seen = []
  globalThis.fetch = async (url, init) => {
    seen.push({ url, headers: init?.headers })
    const body = routes[url]
    if (!body) return new Response("missing", { status: 404 })
    return new Response(JSON.stringify(body), {
      headers: { "content-type": "application/json" },
    })
  }
  return seen
}

const style = (sources, extra = {}) => ({
  version: 8,
  sources,
  layers: [{ id: "bg", type: "background" }],
  ...extra,
})

test("transformRequest rewrites URLs or whole requests per kind", () => {
  assert.deepEqual(resolveRequest(undefined, "https://a/x", "Tile"), {
    url: "https://a/x",
  })
  const transform = (url, kind) =>
    kind === "Tile" ? `${url}?key=1` : { url, headers: { auth: "t" } }
  assert.deepEqual(resolveRequest(transform, "https://a/x", "Tile"), {
    url: "https://a/x?key=1",
  })
  assert.deepEqual(resolveRequest(transform, "https://a/s.json", "Style"), {
    url: "https://a/s.json",
    headers: { auth: "t" },
  })
  assert.deepEqual(
    resolveRequest(() => undefined, "https://a/x", "Source"),
    {
      url: "https://a/x",
    },
  )
})

test("a style URL is the base for its TileJSON and tiles", async () => {
  const seen = serve({
    "https://maps.test/styles/light.json": style({
      v: { type: "vector", url: "../tiles.json", maxzoom: 15 },
    }),
    "https://maps.test/tiles.json": {
      tiles: ["/t/{z}/{x}/{y}.pbf"],
      maxzoom: 14,
      attribution: "© Test",
    },
  })
  const loaded = await loadVectorStyle("https://maps.test/styles/light.json", {
    transformRequest: (url, kind) => ({ url, headers: { kind } }),
  })
  assert.deepEqual(loaded.source, {
    id: "v",
    tiles: ["https://maps.test/t/{z}/{x}/{y}.pbf"],
    minZoom: 0,
    maxZoom: 15,
    attribution: "© Test",
  })
  assert.deepEqual(
    seen.map((r) => r.headers.kind),
    ["Style", "Source"],
  )
})

test("a style object resolves relative URLs against baseUrl", async () => {
  serve({})
  const input = style(
    { v: { type: "vector", tiles: ["tiles/{z}/{x}/{y}.mvt"] } },
    { "font-faces": { "Noto Sans Regular": "fonts/noto.woff2" } },
  )
  const loaded = await loadVectorStyle(input, {
    baseUrl: "https://cdn.test/style/",
  })
  assert.deepEqual(loaded.source.tiles, [
    "https://cdn.test/style/tiles/{z}/{x}/{y}.mvt",
  ])
  assert.deepEqual(loaded.fontFaces, [
    {
      name: "Noto Sans Regular",
      url: "https://cdn.test/style/fonts/noto.woff2",
      unicodeRange: undefined,
    },
  ])
  // The input object is not changed or kept.
  assert.notEqual(loaded.style, input)
})

test("styles with several vector sources, or none, are rejected", async () => {
  serve({})
  await assert.rejects(
    loadVectorStyle(
      style({
        a: { type: "vector", tiles: ["https://a/{z}/{x}/{y}"] },
        b: { type: "vector", tiles: ["https://b/{z}/{x}/{y}"] },
      }),
    ),
    { kind: "unsupported", message: /several vector sources.*a, b/ },
  )
  await assert.rejects(loadVectorStyle(style({})), { kind: "unsupported" })
  await assert.rejects(loadVectorStyle({ version: 7 }), { kind: "style" })
})

test("fonts: style font-faces, the host's families, then the name's own", () => {
  const input = style(
    {},
    {
      layers: [
        {
          id: "a",
          type: "symbol",
          layout: {
            "text-font": [
              "step",
              ["zoom"],
              ["literal", ["Inter Bold"]],
              10,
              ["literal", ["Noto Sans Regular"]],
            ],
          },
        },
        {
          id: "b",
          type: "symbol",
          layout: { "text-font": ["Open Sans Italic"] },
        },
      ],
    },
  )
  assert.deepEqual([...fontNames(input)].sort(), [
    "Inter Bold",
    "Noto Sans Regular",
    "Open Sans Italic",
  ])
  const table = fontTable(
    input,
    [{ name: "Noto Sans Regular", url: "https://f/noto.woff2" }],
    (name) => (name.startsWith("Inter") ? '"Inter Variable"' : undefined),
  )
  assert.deepEqual(table, {
    "Noto Sans Regular": { family: '"Noto Sans Regular"', face: true },
    "Inter Bold": { family: '"Inter Variable"' },
  })
  // A loaded face is drawn as is; a mapped family keeps the name's weight.
  assert.equal(
    cssFont(["Noto Sans Regular"], 12, table),
    '400 12px "Noto Sans Regular", system-ui, sans-serif',
  )
  assert.equal(
    cssFont(["Inter Bold", "Open Sans Italic"], 12, table),
    '700 12px "Inter Variable", "Open Sans", system-ui, sans-serif',
  )
})
