import type { CesiumWidget } from "cesium"

/**
 * While the camera moves, renders at one device pixel per CSS pixel; full
 * resolution returns `settleMs` after it stops. On a 2× screen a full
 * resolution frame fills 4× the pixels, which costs frames on weaker GPUs.
 * `enabled()` is read on every move, so it can be toggled live.
 */
export function installMotionResolution(
  widget: CesiumWidget,
  enabled: () => boolean,
  settleMs = 150,
): void {
  let full: number | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  widget.camera.moveStart.addEventListener(() => {
    clearTimeout(timer)
    const ratio = devicePixelRatio || 1
    if (full !== undefined || !enabled() || ratio <= 1) return
    full = widget.resolutionScale
    widget.resolutionScale = full / ratio
  })
  widget.camera.moveEnd.addEventListener(() => {
    if (full === undefined) return
    clearTimeout(timer)
    timer = setTimeout(() => {
      if (full !== undefined) widget.resolutionScale = full
      full = undefined
      widget.scene.requestRender()
    }, settleMs)
  })
}
