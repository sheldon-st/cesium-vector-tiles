import type { LineText } from "@workspace/geo-vector-tiles"
import {
  type Billboard,
  BillboardCollection,
  Cartesian2,
  Cartesian3,
  type Scene,
} from "cesium"
import { type GlyphStyle, glyphImage } from "./glyph-images.ts"
import type { PlacedGlyph } from "./line-placement.ts"

/** A placed line label: its look, its line and where each glyph sits. */
export interface LineLabelPlacement {
  style: GlyphStyle & { offsetY: number }
  line: LineText
  glyphs: PlacedGlyph[]
}

interface LiveGlyph {
  billboard: Billboard
  image: string
}

/** The screen offset that moves a glyph `offset` px "down" from its line. */
export function perpendicular(angle: number, offset: number): [number, number] {
  return [-Math.sin(angle) * offset, Math.cos(angle) * offset]
}

/** Where glyph `g` sits on `path` (lon, lat pairs), as a globe position. */
function positionOn(path: readonly number[], g: PlacedGlyph): Cartesian3 {
  const i = g.segment * 2
  const lon = path[i] + (path[i + 2] - path[i]) * g.t
  const lat = path[i + 1] + (path[i + 3] - path[i + 1]) * g.t
  return Cartesian3.fromDegrees(lon, lat)
}

/**
 * Road and river names as one rotated billboard per glyph (Cesium's Label
 * can't rotate). Billboards are reused per label and glyph across passes and
 * moved in place; their images come from `glyphImage`, keyed so the atlas
 * holds each character and style once.
 */
export class LineLabelGlyphs {
  private readonly collection: BillboardCollection
  private readonly live = new Map<string, LiveGlyph>()

  constructor(scene: Scene) {
    this.collection = new BillboardCollection({ scene })
    this.collection.show = false
    scene.primitives.add(this.collection)
    scene.primitives.lowerToBottom(this.collection)
  }

  set show(show: boolean) {
    this.collection.show = show
  }

  /** Shows exactly these labels' glyphs. */
  reconcile(labels: ReadonlyMap<string, LineLabelPlacement>): void {
    const keep = new Set<string>()
    for (const [key, label] of labels)
      label.glyphs.forEach((glyph, index) => {
        const char = label.line.chars[index]
        if (!char?.trim()) return
        const id = `${key}#${index}`
        keep.add(id)
        this.showGlyph(id, char, label, glyph)
      })
    for (const [id, entry] of this.live)
      if (!keep.has(id)) {
        this.collection.remove(entry.billboard)
        this.live.delete(id)
      }
  }

  private showGlyph(
    id: string,
    char: string,
    label: LineLabelPlacement,
    glyph: PlacedGlyph,
  ): void {
    const image = glyphImage(char, label.style)
    const [ox, oy] = perpendicular(glyph.angle, label.style.offsetY)
    const position = positionOn(label.line.path, glyph)
    const pixelOffset = new Cartesian2(ox, oy)
    // Cesium turns billboards counter-clockwise; screen angles run clockwise.
    const rotation = -glyph.angle
    let entry = this.live.get(id)
    if (!entry) {
      const billboard = this.collection.add({
        position,
        pixelOffset,
        rotation,
        disableDepthTestDistance: Number.POSITIVE_INFINITY,
      })
      entry = { billboard, image: "" }
      this.live.set(id, entry)
    }
    const { billboard } = entry
    billboard.position = position
    billboard.pixelOffset = pixelOffset
    billboard.rotation = rotation
    if (entry.image !== image.key) {
      billboard.setImage(image.key, image.canvas)
      billboard.width = image.width
      billboard.height = image.height
      entry.image = image.key
    }
  }

  destroy(scene: Scene): void {
    this.live.clear()
    if (!scene.isDestroyed() && scene.primitives.contains(this.collection))
      scene.primitives.remove(this.collection)
  }
}
