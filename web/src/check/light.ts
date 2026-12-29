// Report key: selection_light, checked by tools/gate_checks/light.py.
// The selection light, measured: on the membrane, `resn MOL` entered in the field, then in each look the view rendered
// offscreen with the marks on, with them off, and as the export renders it; a crop around the selection from each,
// with the look's background and the dimming of the unselected atoms in effect; then, the selection's atoms at 40%
// (`opacity 40, resn MOL, atoms`, removed after), each look's marks crop again (`glass`).
// This step runs last, just before the report is posted (which reads only the status line, the canvas and target
// sizes and the GPU errors), so it does not put the scene or the camera back: it leaves the membrane open, framed as
// opening it framed it. It leaves the selection cleared (with [, select back), the view's marks and look as they were
// (it never changes them), the selection field, status line and dock (so the canvas size) as they were. A step added
// after it must restore
// whatever else it needs.
import { selectAtoms } from "../core/select.ts";
import { transformPoint, type Vec3 } from "../core/math.ts";
import { $, nextFrames } from "../ui/dom.ts";
import type { CheckCtx } from "./context.ts";
import { restoreBaseStyle } from "./console.ts";
import { openAgain } from "./opening.ts";
import { typeLine, typeUnlogged } from "./page_state.ts";
import { enterSelection } from "./selections.ts";

/** The scene opened, and the selection lit on it. */
const SCENE = "membrane";
const SELECTION = "resn MOL";
/** The offscreen render's size and samples, and the side of the square crop taken from it. */
const WIDTH = 1920;
const HEIGHT = 1080;
const SAMPLES = 1;
const CROP = 128;
/** The most frames the check waits for the selection to reach the renderer. */
const WAIT_FRAMES = 600;

/**
 * One look's three crops (RGBA bytes, row-major, base64), its background as sRGB bytes [r, g, b], and the dimming D in
 * effect when the marks crop was rendered.
 */
export interface LightLook {
  look: string;
  marks: string;
  plain: string;
  export: string;
  /** The first look only: its marks crop rendered a second time, the same bytes (offscreen renders are reproducible). */
  again?: string;
  /** With the marks on and the selection's atoms at 40% (`opacity 40, SELECTION, atoms`): the light kept. */
  glass: string;
  background: [number, number, number];
  dim: number;
}

export interface SelectionLight {
  scene: string;
  selection: string;
  atoms: number;
  size: number;
  looks: LightLook[];
}

/** Bytes as base64. */
function base64(bytes: Uint8Array): string {
  let text = "";
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(text);
}

/** The CROP×CROP square of an RGBA image (width×height) whose top-left corner is (x0, y0), as base64. */
function crop(pixels: Uint8ClampedArray, width: number, x0: number, y0: number): string {
  const out = new Uint8Array(CROP * CROP * 4);
  for (let y = 0; y < CROP; y++) {
    const from = ((y0 + y) * width + x0) * 4;
    out.set(pixels.subarray(from, from + CROP * 4), y * CROP * 4);
  }
  return base64(out);
}

/** Wait until the renderer has marked a selection since `before` (its count of selections then), frame by frame. */
async function selectionMarked(ctx: CheckCtx, before: number, what: string): Promise<void> {
  for (let i = 0; ctx.app.renderer.selections === before; i++) {
    if (i >= WAIT_FRAMES) throw new Error(`${what}: the renderer was never told after ${WAIT_FRAMES} frames`);
    await nextFrames(1);
  }
}

/** Open the membrane, if the server lists it, select `resn MOL`, and record the crops around it in every look. */
export async function checkSelectionLight(ctx: CheckCtx): Promise<void> {
  const { app } = ctx;
  if (!app.scenes.some((s) => s.name === SCENE)) return;
  const status = $("status");
  const selectInput = $<HTMLInputElement>("select-input");
  const statusBefore = status.textContent;
  const fieldBefore = selectInput.value;
  const dockBefore = document.body.dataset.dock;
  const viewBefore = $<HTMLCanvasElement>("view");
  const canvasBefore = [viewBefore.width, viewBefore.height, app.targets.width, app.targets.height];

  await openAgain(app, SCENE);
  // Each scene keeps its own style: the light is measured on the membrane as licorice with its water and
  // ions shown, as the steps before used to leave the style; the style found is put back at the end.
  const styleBefore = app.style;
  if (app.style.representation !== "licorice") await typeLine("style licorice");
  if (!app.style.showWater) await typeLine("water on");
  if (!app.style.showIons) await typeLine("ions on");
  const scene = app.installed;
  if (!scene) throw new Error(`${SCENE} is not installed`);
  const mask = selectAtoms(scene, SELECTION);
  const before = app.renderer.selections;
  await enterSelection(SELECTION);
  selectInput.blur(); // the [ sent at the end goes to the view, not to the field
  await selectionMarked(ctx, before, `selecting ${SELECTION}`);

  // The atoms' centroid, as uploaded, on the offscreen render's screen; the crop around it, inside the image.
  const up = app.renderer.uploaded();
  if (!up) throw new Error("no atoms are uploaded");
  // Of the first molecule selected, the view cut open just before it: seen, whatever side the view has.
  let atoms = 0, own = 0, ahead = -Infinity;
  const sum: Vec3 = [0, 0, 0], one = scene.residueIndex[mask.indexOf(1)], { front } = app.camera, toEye = app.camera.view();
  for (let i = 0; i < scene.header.atoms; i++) {
    if (!mask[i]) continue;
    atoms++;
    if (scene.residueIndex[i] !== one) continue;
    own++;
    const at: Vec3 = [up.atoms[i * 4], up.atoms[i * 4 + 1], up.atoms[i * 4 + 2]];
    for (let k = 0; k < 3; k++) sum[k] += at[k];
    ahead = Math.max(ahead, transformPoint(toEye, at)[2] + app.camera.distance);
  }
  app.camera.setFront(ahead + 1);
  let x = WIDTH / 2, y = HEIGHT / 2;
  if (atoms > 0) {
    const centroid: Vec3 = [sum[0] / own, sum[1] / own, sum[2] / own];
    const ndc = transformPoint(app.camera.projection(WIDTH / HEIGHT), transformPoint(app.camera.view(), centroid));
    x = ((ndc[0] + 1) / 2) * WIDTH;
    y = ((1 - ndc[1]) / 2) * HEIGHT;
  }
  const clampTo = (v: number, max: number) => Math.min(Math.max(Math.round(v - CROP / 2), 0), max - CROP);
  const x0 = clampTo(x, WIDTH), y0 = clampTo(y, HEIGHT);

  const looks: LightLook[] = [];
  for (const [name, look] of Object.entries(app.looks)) {
    const { renderer, camera } = app;
    const marks = await renderer.renderPixels(camera, look, WIDTH, HEIGHT, SAMPLES, { marks: true });
    const plain = await renderer.renderPixels(camera, look, WIDTH, HEIGHT, SAMPLES, { marks: false });
    const exported = await renderer.renderPixels(camera, look, WIDTH, HEIGHT, SAMPLES); // as capture renders
    const [r, g, b] = look.background.map((c) => Math.round(Math.min(Math.max(c, 0), 1) * 255));
    looks.push({ look: name, marks: crop(marks, WIDTH, x0, y0), plain: crop(plain, WIDTH, x0, y0),
      export: crop(exported, WIDTH, x0, y0), glass: "", background: [r, g, b], dim: renderer.dim });
    if (looks.length === 1) {
      const again = await renderer.renderPixels(camera, look, WIDTH, HEIGHT, SAMPLES, { marks: true });
      looks[0].again = crop(again, WIDTH, x0, y0);
    }
  }

  // The selection's atoms at 40%: each look's marks crop again, the light around a translucent selection;
  // the rule removed after, so the atoms are drawn as before. Typed for the scenario itself, off the console's log.
  const rulesBefore = app.rules.length;
  const added = await typeUnlogged(`opacity 40, ${SELECTION}, atoms`);
  if (!added.ok || app.rules.length !== rulesBefore + 1) {
    throw new Error(`opacity 40, ${SELECTION}, atoms: ${added.text}`);
  }
  try {
    await nextFrames(2);
    for (const entry of looks) {
      const look = app.looks[entry.look as keyof typeof app.looks];
      const glass = await app.renderer.renderPixels(app.camera, look, WIDTH, HEIGHT, SAMPLES, { marks: true });
      entry.glass = crop(glass, WIDTH, x0, y0);
    }
  } finally {
    await typeUnlogged(`remove ${rulesBefore + 1}`);
    await nextFrames(2);
  }

  // The selection cleared as a person would, with [ (select back: none, before it); the field and status line put
  // back as they were. The membrane stays open, with its camera framing.
  const marked = app.renderer.selections;
  window.dispatchEvent(new KeyboardEvent("keydown", { key: "[", bubbles: true, cancelable: true }));
  await selectionMarked(ctx, marked, "clearing the selection");
  // Should a selection made before come back instead, `pick none` clears it.
  if ($("select-result").textContent !== "") await typeLine("pick none");
  await restoreBaseStyle(app, styleBefore);
  // The console put back as it was with a press on the strip, so the view, the canvas and the targets are the size they
  // were.
  if (document.body.dataset.dock !== dockBefore) {
    $("console-toggle").click();
    const canvas = $<HTMLCanvasElement>("view");
    for (let i = 0; canvas.width !== canvasBefore[0] || canvas.height !== canvasBefore[1]
      || app.targets.width !== canvasBefore[2] || app.targets.height !== canvasBefore[3]; i++) {
      if (i >= WAIT_FRAMES) throw new Error(`putting the dock back: the view not resized after ${WAIT_FRAMES} frames`);
      await nextFrames(1);
    }
  }
  app.camera.setFront(front);
  selectInput.value = fieldBefore;
  status.textContent = statusBefore;
  await nextFrames(10);

  ctx.report.selection_light = { scene: SCENE, selection: SELECTION, atoms, size: CROP, looks };
}
