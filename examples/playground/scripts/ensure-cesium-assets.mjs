// Links Cesium's prebuilt static assets into public/cesium so Vite serves
// them at /cesium (dev) and copies them into dist/cesium (build).
import { existsSync, mkdirSync, rmSync, symlinkSync } from "node:fs"
import { createRequire } from "node:module"
import { dirname, join, relative } from "node:path"
import { fileURLToPath } from "node:url"

const appDir = dirname(dirname(fileURLToPath(import.meta.url)))
const require = createRequire(join(appDir, "package.json"))
const cesiumPackageJson = require.resolve("cesium/package.json")
const cesiumBuild = join(dirname(cesiumPackageJson), "Build", "Cesium")

const publicDir = join(appDir, "public")
const linkPath = join(publicDir, "cesium")

if (!existsSync(cesiumBuild)) {
  console.error(`cesium build directory not found: ${cesiumBuild}`)
  process.exit(1)
}

mkdirSync(publicDir, { recursive: true })
rmSync(linkPath, { recursive: true, force: true })
symlinkSync(relative(publicDir, cesiumBuild), linkPath, "junction")
console.log(`Linked ${linkPath} -> ${cesiumBuild}`)
