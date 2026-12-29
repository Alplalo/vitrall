// Report key: edges, checked by tools/gate_checks/edges.py.
// The image's edges smoothed, measured: on the membrane as the motion step leaves it (open, framed, in the check's base
// style, nothing selected), renders offscreen on a copy of the view's camera moved closer (ZOOM), drawn without the
// last pass that smooths the stair-steps along edges (plain), with it (smooth, and again, to show it reproducible),
// and at twice the size without it (reference); the same square of the image cropped from each.
// It changes nothing in the view (not the scene, the style, the selection, the view's camera, the console or the
// dock: it renders offscreen, on a copy of the camera) and logs no step.
import type { CheckCtx } from "./context.ts";
import { base64, cameraCopy } from "./motion.ts";

/** The scene the step expects open. */
const SCENE = "membrane";
/** The renders' size and samples; the reference is twice the size. */
const WIDTH = 1920;
const HEIGHT = 1080;
const SAMPLES = 32;
/**
 * How far the copy moves in (the camera's zoom): framed whole, the membrane's atoms are a few pixels across and the
 * reference differs from any render at half its size in detail no smoothing recovers; this close they are about 12,
 * as a protein's are in the view, and the stair-steps along their edges are what differs.
 */
const ZOOM = 0.35;
/** The side of the square crop and its top-left corner (pixels) in the renders; twice both in the reference. */
const CROP = 256;
const X0 = 832;
const Y0 = 412;

export interface Edges {
  scene: string;
  width: number;
  height: number;
  samples: number;
  size: number;
  /** RGBA bytes as base64: CROP×CROP for plain, smooth and again, twice the side for the reference. */
  plain: string;
  smooth: string;
  again: string;
  reference: string;
}

/** The side×side square of an RGBA image `width` pixels wide whose top-left corner is (x0, y0), as base64. */
function square(pixels: Uint8ClampedArray, width: number, x0: number, y0: number, side: number): string {
  const out = new Uint8Array(side * side * 4);
  for (let y = 0; y < side; y++) {
    const from = ((y0 + y) * width + x0) * 4;
    out.set(pixels.subarray(from, from + side * 4), y * side * 4);
  }
  return base64(out);
}

/**
 * Render the membrane without and with the smoothing pass, and at twice the size without it, on a copy of the view's
 * camera moved closer, and post the crops as edges; nothing (no edges) unless the membrane is the one object open, as
 * the motion step requires.
 */
export async function checkEdges(ctx: CheckCtx): Promise<void> {
  const { app } = ctx;
  if (!app.scenes.some((s) => s.name === SCENE) || !app.installed) return;
  if (app.objects.length !== 1 || app.objects[0].name !== SCENE) return;
  const { renderer, camera } = app;
  const look = ctx.app.looks[ctx.app.lookName];
  const copy = cameraCopy(camera);
  copy.zoom(ZOOM);
  const plain = await renderer.renderPixels(copy, look, WIDTH, HEIGHT, SAMPLES, { smooth: false });
  const smooth = await renderer.renderPixels(copy, look, WIDTH, HEIGHT, SAMPLES);
  const again = await renderer.renderPixels(copy, look, WIDTH, HEIGHT, SAMPLES);
  const reference = await renderer.renderPixels(copy, look, 2 * WIDTH, 2 * HEIGHT, SAMPLES, { smooth: false });
  ctx.report.edges = {
    scene: SCENE, width: WIDTH, height: HEIGHT, samples: SAMPLES, size: CROP,
    plain: square(plain, WIDTH, X0, Y0, CROP),
    smooth: square(smooth, WIDTH, X0, Y0, CROP),
    again: square(again, WIDTH, X0, Y0, CROP),
    reference: square(reference, 2 * WIDTH, 2 * X0, 2 * Y0, 2 * CROP),
  };
}
