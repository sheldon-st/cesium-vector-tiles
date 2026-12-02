import type { StyleSpecification } from "@maplibre/maplibre-gl-style-spec"
import type { FontTable } from "./fonts.ts"
import type { LabelCandidate } from "./labels.ts"
import type { StyleFontFace } from "./load.ts"
import type { StateRefs } from "./style.ts"
import type { SourceWindow, TileId } from "./tile-math.ts"

/** A MapLibre style document. */
export type VectorStyle = StyleSpecification

/** What a worker needs to draw one style. */
export interface StyleSetup {
  document: VectorStyle
  /** The vector source's id; other sources' layers are skipped. */
  source: string
  /** Global state: the style's defaults with the host's values on top. */
  state: Record<string, unknown>
  fonts: FontTable
  faces: StyleFontFace[]
}

/** What a worker made of a style. */
export interface StyleReport {
  /** Validation errors; when there are any, the previous style stays. */
  errors: string[]
  /** Layers this renderer can't draw, with the reason. */
  skipped: { id: string; reason: string }[]
  /** Global state keys the style reads, by kind of layer. */
  stateRefs: StateRefs
}

/** Messages from the main thread to a tile worker. */
export type WorkerRequest =
  | {
      type: "config"
      /** Decoded source tiles the worker keeps. */
      cacheSize: number
    }
  | ({ type: "style"; style: number; seq: number } & StyleSetup)
  | { type: "state"; style: number; state: Record<string, unknown> }
  | { type: "drop"; style: number }
  | { type: "load"; key: string; data: ArrayBuffer }
  | {
      type: "render"
      id: number
      style: number
      key: string
      tile: TileId
      window: SourceWindow
      /** Canvas size in device pixels. */
      tileSize: number
      /** Paint upside down (for engines that upload ImageBitmaps unflipped). */
      flipY: boolean
    }
  | {
      type: "labels"
      id: number
      style: number
      key: string
      /** The source tile. */
      tile: TileId
      /** Camera zoom (MapLibre convention, fractional). */
      zoom: number
    }

/** Replies from a tile worker. */
export type WorkerReply =
  | ({ type: "styled"; style: number; seq: number } & StyleReport)
  | {
      type: "rendered"
      id: number
      bitmap: ImageBitmap
      features: number
      /** Worker time spent painting, in milliseconds. */
      paintMs: number
      evicted: string[]
    }
  | {
      type: "labels"
      id: number
      labels: LabelCandidate[]
      evicted: string[]
    }
  | { type: "missing"; id: number; evicted: string[] }
  | { type: "failed"; id: number; message: string; evicted: string[] }
