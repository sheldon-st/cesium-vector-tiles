/**
 * Single-glyph images for line labels, which Cesium's Label can't rotate. Each
 * image is one character in one font, colour and halo, drawn at the screen's
 * pixel density. Billboards register them in their atlas by `key`, so the atlas
 * holds one image per character and style however many labels show; it never
 * grows with labels the way one image per label would.
 */

export interface GlyphImage {
  key: string
  canvas: HTMLCanvasElement
  /** Size in CSS pixels. */
  width: number
  height: number
}

export interface GlyphStyle {
  font: string
  size: number
  color: string
  haloColor: string | null
  haloWidth: number
}

const cache = new Map<string, GlyphImage>()

export function glyphImage(char: string, style: GlyphStyle): GlyphImage {
  const halo = style.haloColor ? style.haloWidth : 0
  const key = `${style.font}|${style.color}|${style.haloColor}|${halo}|${char}`
  const cached = cache.get(key)
  if (cached) return cached
  const ratio = Math.min(globalThis.devicePixelRatio || 1, 3)
  const canvas = document.createElement("canvas")
  const context = canvas.getContext("2d")
  if (!context) throw new Error("2D canvas is not available")
  context.font = style.font
  const width = Math.ceil(context.measureText(char).width + 2 * halo + 2)
  const height = Math.ceil(style.size * 1.4 + 2 * halo)
  canvas.width = Math.ceil(width * ratio)
  canvas.height = Math.ceil(height * ratio)
  context.scale(ratio, ratio)
  context.font = style.font
  context.textAlign = "center"
  context.textBaseline = "middle"
  if (style.haloColor && halo > 0) {
    context.lineWidth = 2 * halo
    context.lineJoin = "round"
    context.strokeStyle = style.haloColor
    context.strokeText(char, width / 2, height / 2)
  }
  context.fillStyle = style.color
  context.fillText(char, width / 2, height / 2)
  const image: GlyphImage = { key, canvas, width, height }
  cache.set(key, image)
  return image
}
