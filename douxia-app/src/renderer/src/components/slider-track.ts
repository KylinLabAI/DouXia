/**
 * slider-track.ts — pure helpers for the slider challenge (DouXia port of
 * FaXia `src/gui/renderer/components/slider-track.ts`).
 *
 * The trajectory is the anti-script signal: the server analyses the pointer
 * samples (timing jitter, y-wobble, overshoot-and-correct) the same way it
 * would judge a human drag, so the samples must be recorded from REAL pointer
 * events — never synthesized.
 */

/** One pointer sample of the drag trajectory (the SDK's wire shape). */
export interface SliderTrackPoint {
  /** Milliseconds since the drag started (monotonic, first sample ~0). */
  t: number
  /** Horizontal position in DISPLAY pixels (the rendered image's frame). */
  x: number
  /** Vertical position in DISPLAY pixels, relative to the drag start. */
  y: number
}

/**
 * Record one pointer sample. Coordinates are relative to the puzzle image's
 * top-left corner in display pixels; `startedAt` is the `performance.now()`
 * of the drag start.
 */
export function trackPoint(clientX: number, clientY: number, originX: number, originY: number, startedAt: number): SliderTrackPoint {
  return {
    t: Math.max(0, Math.round(performance.now() - startedAt)),
    x: Math.max(0, Math.round(clientX - originX)),
    y: Math.round(clientY - originY),
  }
}

/** The wire solution: display-frame answer plus the challenge's authoring width. */
export interface BuildSolutionArgs {
  token: string
  /** The user's landing position in DISPLAY pixels. */
  userX: number
  /** Width the challenge coordinates were authored in (`challenge.image_width`). */
  originalWidth: number
  /** The rendered (display) width of the puzzle image. */
  displayWidth: number
  track: SliderTrackPoint[]
}

/** Assemble the `SliderSolution` the SDK (and the server) expects. */
export function buildSliderSolution(args: BuildSolutionArgs): {
  token: string
  user_x: number
  original_width: number
  display_width: number
  track: SliderTrackPoint[]
} {
  return {
    token: args.token,
    user_x: Math.round(args.userX),
    original_width: args.originalWidth,
    display_width: Math.round(args.displayWidth),
    track: args.track,
  }
}
