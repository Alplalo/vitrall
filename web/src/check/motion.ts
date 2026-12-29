// Report key: motion_ao, checked by tools/gate_checks/motion.py.
// The shading while the camera turns, measured: on the membrane as the selection light's step leaves it (open, framed,
// in the check's base style, nothing selected), a turn rendered offscreen on copies of the view's camera, its last
// frame drawn with the occlusion's history carried along (moving, and again, to show it reproducible), the same turn
// with each frame starting again as the view drew it before (reset), and a still render settled at the same final
// camera (still); the central square of each.
// It changes nothing in the view (not the scene, the style, the selection, the view's camera, the console or the
// dock: it renders offscreen, on copies of the camera) and logs no step.
import { Camera } from "../core/camera.ts";
import { MOTION_HISTORY } from "../core/motion.ts";
import type { CheckCtx } from "./context.ts";

/** The scene the step expects open. */
const SCENE = "membrane";
/** The renders' size, the turn's frames after the first and its horizontal drag per frame (pixels on the height). */
const WIDTH = 1280;
const HEIGHT = 720;
const STEPS = 24;
const DRAG = 6;
/** The still render's samples. */
const SAMPLES = 64;
/** The side of the central square crop. */
const CROP = 256;

export interface MotionAo {
  scene: string;
  width: number;
  height: number;
  steps: number;
  drag: number;
  cap: number;
  size: number;
  /** RGBA bytes as base64, CROP×CROP each, all at the same final camera. */
  moving: string;
  again: string;
  reset: string;
  still: string;
}

/** A copy of the camera as it is now, as the figure capture copies it: turning the copy leaves the view's alone. */
export function cameraCopy(camera: Camera): Camera {
  const shot = new Camera();
  shot.target = [...camera.target];
  shot.distance = camera.distance;
  shot.rotation = [...camera.rotation];
  shot.fovY = camera.fovY;
  shot.extent = camera.extent;
  shot.front = camera.front;
  return shot;
}

/** Bytes as base64. */
export function base64(bytes: Uint8Array): string {
  let text = "";
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(text);
}

/** The central CROP×CROP square of an RGBA image (WIDTH×HEIGHT), as base64. */
function crop(pixels: Uint8ClampedArray): string {
  const x0 = (WIDTH - CROP) / 2, y0 = (HEIGHT - CROP) / 2;
  const out = new Uint8Array(CROP * CROP * 4);
  for (let y = 0; y < CROP; y++) {
    const from = ((y0 + y) * WIDTH + x0) * 4;
    out.set(pixels.subarray(from, from + CROP * 4), y * CROP * 4);
  }
  return base64(out);
}

/**
 * Render the turns and the still view on copies of the view's camera, and post the crops as motion_ao; nothing (no
 * motion_ao) unless the membrane is the one object open, as the selection light's step leaves it when the server lists it.
 */
export async function checkMotion(ctx: CheckCtx): Promise<void> {
  const { app } = ctx;
  if (!app.scenes.some((s) => s.name === SCENE) || !app.installed) return;
  if (app.objects.length !== 1 || app.objects[0].name !== SCENE) return;
  const { renderer, camera } = app;
  const look = ctx.app.looks[ctx.app.lookName];
  const turn = (c: Camera) => c.orbit(DRAG, 0, HEIGHT);
  const [first, second, third, fourth] = [0, 1, 2, 3].map(() => cameraCopy(camera));
  const moving = await renderer.renderMotion(first, look, WIDTH, HEIGHT, STEPS, turn);
  const again = await renderer.renderMotion(second, look, WIDTH, HEIGHT, STEPS, turn);
  const reset = await renderer.renderMotion(third, look, WIDTH, HEIGHT, STEPS, turn, { carry: false });
  for (let i = 0; i < STEPS; i++) turn(fourth);
  const still = await renderer.renderPixels(fourth, look, WIDTH, HEIGHT, SAMPLES);
  ctx.report.motion_ao = {
    scene: SCENE, width: WIDTH, height: HEIGHT, steps: STEPS, drag: DRAG, cap: MOTION_HISTORY, size: CROP,
    moving: crop(moving), again: crop(again), reset: crop(reset), still: crop(still),
  };
}
