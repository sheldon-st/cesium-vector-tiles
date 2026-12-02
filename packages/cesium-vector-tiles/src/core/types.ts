import type { StyleSpecification } from "@maplibre/maplibre-gl-style-spec"
import type { LabelCandidate } from "./labels.ts"
import type { SourceWindow, TileId } from "./tile-math.ts"

/** A MapLibre style document. */
export type VectorStyle = StyleSpecification

/** Messages from the main thread to a tile worker. */
export type WorkerRequest =
  | {
      type: "init"
      style: VectorStyle
      /** Canvas size in device pixels. */
      tileSize: number
      /** Paint upside down (for engines that upload ImageBitmaps unflipped). */
      flipY: boolean
      /** Decoded source tiles each worker keeps. */
      cacheSize: number
    }
  | { type: "load"; key: string; data: ArrayBuffer }
  | {
      type: "render"
      id: number
      key: string
      tile: TileId
      window: SourceWindow
    }
  | {
      type: "labels"
      id: number
      key: string
      /** The source tile. */
      tile: TileId
      /** Camera zoom (MapLibre convention, fractional). */
      zoom: number
    }

/** Replies from a tile worker. */
export type WorkerReply =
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
  | { type: "skipped"; layers: { id: string; reason: string }[] }
