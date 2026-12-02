// Builds dist/ for npm: tsc emits one .js, .d.ts and source map per module,
// rewriting relative ".ts" imports to ".js".
//
// tsc leaves strings alone, so the pool's worker URL,
// `new URL("./worker.ts", import.meta.url)`, would still name the source file.
// This rewrites it to "./worker.js", the emitted file next to pool.js, which
// is the pattern Vite, webpack 5, Rollup and esbuild detect to bundle the
// worker. The source keeps ".ts" so the package runs untranspiled in
// development.
import { execFileSync } from "node:child_process"
import { readFileSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const dist = join(root, "dist")

rmSync(dist, { recursive: true, force: true })
execFileSync("tsc", ["-p", "tsconfig.build.json"], {
  cwd: root,
  stdio: "inherit",
})

const pool = join(dist, "core", "pool.js")
const source = readFileSync(pool, "utf8")
const pattern = /new URL\((["'])\.\/worker\.ts\1, import\.meta\.url\)/g
const matches = source.match(pattern) ?? []
if (matches.length !== 1) {
  console.error(
    `build: expected one worker URL in ${pool}, found ${matches.length}`,
  )
  process.exit(1)
}
writeFileSync(
  pool,
  source.replace(pattern, 'new URL("./worker.js", import.meta.url)'),
)
console.log("build: dist/ written")
