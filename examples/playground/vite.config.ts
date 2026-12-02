import { defineConfig } from "vite"

// Cesium's static assets (workers, assets, widgets CSS) are served from
// /cesium through a public/cesium symlink into node_modules, made by
// scripts/ensure-cesium-assets.mjs on install. CESIUM_BASE_URL points
// Cesium's loader at it.
export default defineConfig({
  define: {
    CESIUM_BASE_URL: JSON.stringify("/cesium"),
  },
  // The tile painters are module workers.
  worker: { format: "es" },
  // Cesium is one large chunk; that's expected for a demo.
  build: { chunkSizeWarningLimit: 6000 },
})
