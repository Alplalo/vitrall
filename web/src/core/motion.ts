// What a frame's ambient occlusion keeps of the frames before it: pure, no GPU (gpu/renderer.ts applies it).
// While nothing changes the history is the pixel's own; when only the camera moved it is carried along from where each
// pixel's surface point lay in the previous frame; after any other change it starts again.

/**
 * The most frames of history a pixel keeps while the camera moves (gpu/renderer.ts exports it). One: a turning view
 * blends each frame half and half with the one before. Screen-space occlusion changes with the view, so a longer history
 * lags behind a turn: on the membrane, 2 frames and more came out further from the settled image than 1.
 */
export const MOTION_HISTORY = 1;

/** What a frame was drawn with, as far as its occlusion's history goes. */
export interface FrameKey {
  /** The camera's `version`: bumped by every change, the camera's own and the redraws after a scene change. */
  version: number;
  /** The camera's `moves`: bumped only by the camera's own changes. */
  moves: number;
  /** The occlusion's parameters (radius, intensity, bias). */
  occlusion: readonly number[];
}

/**
 * How this frame takes the previous one's occlusion history: "still" (each pixel its own), "moved" (reprojected,
 * when only the camera moved since and `carry` allows it) or "reset" (none: new targets, new occlusion parameters, or
 * any change besides the camera's own).
 */
export function historyStep(last: FrameKey | null, now: FrameKey, carry: boolean): "still" | "moved" | "reset" {
  if (last === null) return "reset";
  if (last.occlusion.length !== now.occlusion.length || last.occlusion.some((v, i) => v !== now.occlusion[i])) {
    return "reset";
  }
  if (now.version === last.version) return "still";
  if (carry && now.version - last.version === now.moves - last.moves) return "moved";
  return "reset";
}
