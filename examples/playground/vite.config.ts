import { defaultClientConditions, defineConfig } from "vite"

// Served from a sub-path on GitHub Pages (BASE_PATH=/cesium-vector-tiles/);
// from the root everywhere else.
const base = process.env.BASE_PATH ?? "/"

// Cesium's static assets (workers, assets, widgets CSS) are served from
// <base>cesium through a public/cesium symlink into node_modules, made by
// scripts/ensure-cesium-assets.mjs on install. CESIUM_BASE_URL points
// Cesium's loader at it.
export default defineConfig({
  base,
  define: {
    CESIUM_BASE_URL: JSON.stringify(`${base}cesium`),
  },
  resolve: {
    // Use the library's TypeScript sources, so edits to the package reload
    // here without a build. USE_DIST=1 uses its built dist/ instead, as an
    // npm install would (CI builds both ways).
    conditions: [
      ...(process.env.USE_DIST === "1" ? [] : ["@artish-io/source"]),
      ...defaultClientConditions,
    ],
  },
  // The tile painters are module workers.
  worker: { format: "es" },
  // Cesium is one large chunk; that's expected for a demo.
  build: { chunkSizeWarningLimit: 6000 },
})
