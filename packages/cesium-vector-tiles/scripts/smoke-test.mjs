// Installs the packed tarball into fresh Vite and webpack apps, as an npm user
// would, builds them, and checks that each bundler emitted the tile worker as
// its own file. That catches a broken worker URL in dist/core/pool.js, which
// no unit test sees.
//
// Usage: node scripts/smoke-test.mjs [vite|webpack ...]   (default: both)
// Needs network access for npm install.
import { execFileSync } from "node:child_process"
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const peer = JSON.parse(readFileSync(join(root, "package.json"), "utf8"))
  .peerDependencies.cesium

const entry = `import { VectorTileLayer } from "@artish-io/cesium-vector-tiles"

// Kept reachable so the pool, and with it the worker, stays in the bundle.
globalThis.start = (url) => VectorTileLayer.fromStyle(url)
`

const apps = {
  vite: {
    deps: ["vite"],
    files: {
      "index.html": `<!doctype html><script type="module" src="/src/main.js"></script>`,
      "src/main.js": entry,
    },
    build: ["vite", "build", "--logLevel", "warn"],
  },
  webpack: {
    deps: ["webpack", "webpack-cli"],
    files: {
      "src/main.js": entry,
      "webpack.config.js": `export default {
  mode: "production",
  entry: "./src/main.js",
  output: { path: new URL("./dist", import.meta.url).pathname, clean: true },
  performance: { hints: false },
}
`,
    },
    build: ["webpack", "--no-stats"],
  },
}

const run = (command, args, cwd) =>
  execFileSync(command, args, { cwd, stdio: ["ignore", "inherit", "inherit"] })

const wanted = process.argv.slice(2)
for (const name of wanted) {
  if (!(name in apps)) {
    console.error(`smoke: unknown app "${name}" (${Object.keys(apps)})`)
    process.exit(1)
  }
}

const work = mkdtempSync(join(tmpdir(), "cvt-smoke-"))
let failed = false
try {
  // pnpm pack runs prepack, which builds dist/.
  run("pnpm", ["pack", "--pack-destination", work], root)
  const tarball = readdirSync(work).find((f) => f.endsWith(".tgz"))
  if (!tarball) throw new Error("smoke: pnpm pack wrote no tarball")

  for (const name of wanted.length ? wanted : Object.keys(apps)) {
    const app = apps[name]
    const dir = join(work, name)
    for (const [path, text] of Object.entries(app.files)) {
      mkdirSync(dirname(join(dir, path)), { recursive: true })
      writeFileSync(join(dir, path), text)
    }
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({ name: `smoke-${name}`, private: true, type: "module" }),
    )
    console.log(`smoke: ${name}: installing`)
    run(
      "npm",
      [
        "install",
        "--no-audit",
        "--no-fund",
        "--loglevel=error",
        join(work, tarball),
        `cesium@${peer}`,
        ...app.deps,
      ],
      dir,
    )
    console.log(`smoke: ${name}: building`)
    run("npx", ["--no-install", ...app.build], dir)

    const problem = checkWorker(join(dir, "dist"))
    if (problem) {
      console.error(`smoke: ${name}: FAIL: ${problem}`)
      failed = true
    } else {
      console.log(`smoke: ${name}: ok, the worker is its own file`)
    }
  }
} finally {
  rmSync(work, { recursive: true, force: true })
}
process.exit(failed ? 1 : 0)

/**
 * The worker chunk answers the pool's messages ("styled", "rendered") and
 * creates no workers itself; the chunk with the pool does create one.
 */
function checkWorker(dist) {
  const scripts = readdirSync(dist, { recursive: true })
    .filter((f) => f.endsWith(".js"))
    .map((f) => readFileSync(join(dist, f), "utf8"))
  if (!scripts.some((s) => s.includes("new Worker("))) {
    return "no chunk creates a Worker"
  }
  // Minifiers pick the quotes: Vite's writes `styled`.
  const literal = (word) => new RegExp(`["'\`]${word}["'\`]`)
  const worker = scripts.filter(
    (s) =>
      literal("styled").test(s) &&
      literal("rendered").test(s) &&
      !s.includes("new Worker("),
  )
  return worker.length === 1
    ? undefined
    : `expected one worker chunk, found ${worker.length}`
}
