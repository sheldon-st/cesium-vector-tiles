import type { VectorStyle } from "@workspace/cesium-vector-tiles"

const LIMIT = 100

/**
 * Undo and redo as whole-style snapshots. A gesture (dragging a colour, a
 * slider) is one step: `before` keeps the style from before its first edit,
 * and `commit` ends the step.
 */
export class StyleHistory {
  private readonly past: VectorStyle[] = []
  private future: VectorStyle[] = []
  private pending: VectorStyle | undefined
  onChange: () => void = () => {}

  get canUndo(): boolean {
    return this.past.length > 0 || this.pending !== undefined
  }

  get canRedo(): boolean {
    return this.future.length > 0
  }

  /** Call with the style before an edit. */
  before(current: VectorStyle): void {
    if (!this.pending) {
      this.pending = current
      this.onChange()
    }
  }

  /** Ends the current step. */
  commit(): void {
    if (!this.pending) return
    this.past.push(this.pending)
    if (this.past.length > LIMIT) this.past.shift()
    this.future = []
    this.pending = undefined
    this.onChange()
  }

  /** One step in one go: `current` is the style before it. */
  record(current: VectorStyle): void {
    this.commit()
    this.before(current)
    this.commit()
  }

  /** The style to go back to, given the one shown now. */
  undo(current: VectorStyle): VectorStyle | undefined {
    this.commit()
    const previous = this.past.pop()
    if (previous) this.future.push(current)
    this.onChange()
    return previous
  }

  redo(current: VectorStyle): VectorStyle | undefined {
    const next = this.future.pop()
    if (next) this.past.push(current)
    this.onChange()
    return next
  }

  clear(): void {
    this.past.length = 0
    this.future = []
    this.pending = undefined
    this.onChange()
  }
}
