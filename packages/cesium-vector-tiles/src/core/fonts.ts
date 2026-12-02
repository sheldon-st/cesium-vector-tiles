/**
 * Fonts for labels. MapLibre styles name fonts by full name ("Open Sans
 * Semibold Italic") and fetch SDF glyphs for them; here they become CSS fonts,
 * drawn by the browser. A style's `font-faces` are loaded as web fonts; other
 * names map to a CSS family through the host's `fontFamily`, or by splitting
 * the name into family, weight and style.
 */
import type { StyleFontFace } from "./load.ts"
import type { VectorStyle } from "./types.ts"

/** How one font name is drawn. */
export interface FontChoice {
  /** CSS family list, quoted where needed, e.g. `"Inter", sans-serif`. */
  family: string
  /** A web font loaded for exactly this name: no weight or style to apply. */
  face?: boolean
}

/** Font names (as `text-font` uses them) and how they are drawn. */
export type FontTable = Record<string, FontChoice>

/**
 * Maps a style font name to a CSS family, or `undefined` for the default
 * (the name without its weight and style words, then the system UI font).
 */
export type FontFamilyResolver = (name: string) => string | undefined

const WEIGHTS: Record<string, number> = {
  thin: 100,
  hairline: 100,
  extralight: 200,
  ultralight: 200,
  light: 300,
  regular: 400,
  book: 400,
  medium: 500,
  semibold: 600,
  demibold: 600,
  bold: 700,
  extrabold: 800,
  black: 900,
  heavy: 900,
}

const FALLBACK = "system-ui, sans-serif"

/** Splits "Montserrat SemiBold Italic" into family, weight and italic. */
function parseName(name: string): {
  family: string
  weight: number
  italic: boolean
} {
  let weight = 400
  let italic = false
  const kept: string[] = []
  for (const word of name.split(/\s+/)) {
    const lower = word.toLowerCase()
    if (lower === "italic" || lower === "oblique") italic = true
    else if (lower in WEIGHTS) weight = WEIGHTS[lower]
    else kept.push(word)
  }
  return { family: kept.join(" "), weight, italic }
}

/**
 * CSS font for a MapLibre font stack such as ["Montserrat SemiBold Italic",
 * "Open Sans Bold"]: weight and style from the first name, its family first,
 * then the stack's other families, then the system UI font.
 */
export function cssFont(
  stack: readonly string[],
  size: number,
  table: FontTable = {},
): string {
  const first = stack[0] ?? ""
  const parsed = parseName(first)
  const firstChoice = table[first]
  const weight = firstChoice?.face ? 400 : parsed.weight
  const italic = firstChoice?.face ? false : parsed.italic
  const families: string[] = []
  for (const name of stack) {
    const choice = table[name]
    const family = choice ? choice.family : `"${parseName(name).family}"`
    if (family !== '""' && !families.includes(family)) families.push(family)
  }
  families.push(FALLBACK)
  return `${italic ? "italic " : ""}${weight} ${Math.round(size * 10) / 10}px ${families.join(", ")}`
}

/**
 * Every font name the style's `text-font` values mention.
 * @internal Exported for tests.
 */
export function fontNames(style: VectorStyle): Set<string> {
  const names = new Set<string>()
  const visit = (value: unknown): void => {
    if (typeof value === "string") names.add(value)
    else if (Array.isArray(value)) for (const item of value) visit(item)
    else if (value && typeof value === "object")
      for (const item of Object.values(value)) visit(item)
  }
  for (const layer of style.layers)
    if (layer.type === "symbol") visit(layer.layout?.["text-font"])
  // Expression operators ("literal", "step", "zoom", …) are not fonts.
  for (const word of [...names]) if (!/\s/.test(word)) names.delete(word)
  return names
}

/** Quotes a family name for CSS. */
function quote(name: string): string {
  return `"${name.replaceAll('"', "")}"`
}

/**
 * The font table for a style: its `font-faces` drawn as loaded web fonts,
 * then `resolve`'s answers for its other font names.
 */
export function fontTable(
  style: VectorStyle,
  faces: readonly StyleFontFace[],
  resolve: FontFamilyResolver | undefined,
): FontTable {
  const table: FontTable = {}
  for (const face of faces)
    table[face.name] = { family: quote(face.name), face: true }
  if (resolve)
    for (const name of fontNames(style)) {
      if (table[name]) continue
      const family = resolve(name)
      if (family) table[name] = { family }
    }
  return table
}

/**
 * Adds the style's web fonts to `fonts` and resolves once they have loaded
 * (or failed: labels then use the next family in their stack). Faces with a
 * `unicode-range` are only added: the browser fetches the ranges it needs.
 */
export function loadFontFaces(
  fonts: { add(font: FontFace): void } | undefined,
  faces: readonly StyleFontFace[],
): Promise<void> {
  if (!fonts || typeof FontFace === "undefined" || !faces.length)
    return Promise.resolve()
  const loads = faces.map((face) => {
    const font = new FontFace(face.name, `url(${JSON.stringify(face.url)})`, {
      unicodeRange: face.unicodeRange,
    })
    fonts.add(font)
    if (face.unicodeRange) return undefined
    return font.load().catch(() => undefined)
  })
  return Promise.all(loads).then(() => undefined)
}
