/** What went wrong, for `errorEvent` listeners and thrown errors. */
export type VectorTileErrorKind =
  /** The style could not be loaded or is invalid; the last good one stays. */
  | "style"
  /** The style uses something this renderer can't draw yet. */
  | "unsupported"
  /** A source tile could not be fetched or decoded. */
  | "tile"
  /** A tile worker failed. */
  | "worker"

/** An error from loading, editing or drawing a vector tile style. */
export class VectorTileError extends Error {
  readonly kind: VectorTileErrorKind
  /** The style layer it concerns, if any. */
  readonly layerId?: string

  constructor(kind: VectorTileErrorKind, message: string, layerId?: string) {
    super(message)
    this.name = "VectorTileError"
    this.kind = kind
    this.layerId = layerId
  }
}
