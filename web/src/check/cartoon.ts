// Report key: cartoon, checked by tools/gate_checks/cartoon.py.
// The cartoon as a person meets it: the Trp-cage (scene cage) opened and drawn with `style cartoon` (typed in the
// console), its residues counted as ribbon with their atoms hidden; clicks where the CAs of residues 3, 7, 12 and 17 are
// drawn, each recording the atom picked; then `resi 2-8` entered in the field and the view rendered offscreen with the
// marks on, with them off and as the export renders it, a crop around the selection from each (as light.ts makes them).
// It runs last, after the selection light's step: it puts back the base style, clears the pick, opens again the scene it
// found (one object, listed by the server; a docking entry on the pose it showed, drawn again) with the selection
// active before selected again on it, and leaves the
// selection field and its result line, the console's input, the status line and the dock (so the canvas size) as they
// were.
import { selectAtoms } from "../core/select.ts";
import { transformPoint, type Vec3 } from "../core/math.ts";
import { screenPosition } from "../core/pick.ts";
import { atomLabel, type Scene } from "../core/scene.ts";
import { $, nextFrames } from "../ui/dom.ts";
import type { CheckCtx } from "./context.ts";
import { enterSelection } from "./selections.ts";

/** The scene opened, the residues clicked (by number) and the selection lit on it. */
const SCENE = "cage";
const CLICKED = [3, 7, 12, 17];
const SELECTION = "resi 2-8";
/** The offscreen render's size and samples, and the side of the square crop taken from it, as light.ts's. */
const WIDTH = 1920;
const HEIGHT = 1080;
const SAMPLES = 1;
const CROP = 128;
/** The most frames the check waits for the view to follow. */
const WAIT_FRAMES = 600;

/** One click on the ribbon: the residue number clicked at, and the atom picked (its name, residue number, label). */
export interface CartoonClick {
  expected: number;
  name: string | null;
  residue: number | null;
  label: string | null;
}

export interface CartoonReport {
  scene: string;
  /** The protein residues, and how many of them are drawn as ribbon. */
  residues: number;
  drawn: number;
  /** The atoms of the residues drawn as ribbon, and how many of them are drawn with radius 0. */
  residue_atoms: number;
  hidden_atoms: number;
  clicks: CartoonClick[];
  /** The crops (RGBA bytes, row-major, base64) around the selection: marks on, marks off, as exported. */
  light: { selection: string; atoms: number; size: number; marks: string; plain: string; export: string };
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

/**
 * A selection's text that selects exactly the mask on the scene: the field's text when it does, else the atoms by
 * index (0-based ranges; an index past the last atom for none).
 */
function selectionText(scene: Scene, field: string, mask: Uint8Array): string {
  try {
    const m = selectAtoms(scene, field);
    if (m.length === mask.length && m.every((v, i) => (v !== 0) === (mask[i] !== 0))) return field;
  } catch {
    // Not a selection: the atoms by index instead.
  }
  const ranges: string[] = [];
  for (let i = 0; i < mask.length; i++) {
    if (!mask[i]) continue;
    let j = i;
    while (j + 1 < mask.length && mask[j + 1]) j++;
    ranges.push(j > i ? `${i}-${j}` : `${i}`);
    i = j;
  }
  return `index ${ranges.length > 0 ? ranges.join(" ") : mask.length}`;
}

/** Wait, frame by frame, until `done` holds. */
async function until(done: () => boolean, what: string): Promise<void> {
  for (let i = 0; !done(); i++) {
    if (i >= WAIT_FRAMES) throw new Error(`${what}: not done after ${WAIT_FRAMES} frames`);
    await nextFrames(1);
  }
}

/** Open the Trp-cage, if the server lists it, draw it as cartoon, click its ribbon and light a selection on it. */
export async function checkCartoon(ctx: CheckCtx): Promise<void> {
  const { app } = ctx;
  if (!app.scenes.some((s) => s.name === SCENE)) return;
  const status = $("status");
  const selectInput = $<HTMLInputElement>("select-input");
  const consoleInput = $<HTMLInputElement>("console-input");
  const canvas = $<HTMLCanvasElement>("view");
  const statusBefore = status.textContent;
  const fieldBefore = selectInput.value;
  const selectResult = $("select-result");
  const resultBefore = selectResult.textContent;
  const resultErrorBefore = selectResult.classList.contains("select-error");
  const selectedBefore = app.renderer.selected; // the active selection's atoms (null: none)
  const consoleBefore = consoleInput.value;
  const dockBefore = document.body.dataset.dock;
  const canvasBefore = [canvas.width, canvas.height, app.targets.width, app.targets.height];
  const styleBefore = app.style.representation;
  const found = app.objects.length === 1 && app.scenes.some((s) => s.name === app.objects[0].name)
    ? app.objects[0].name : null;
  // A docking entry found: the pose it shows, which reopening it (on its first pose) does not keep.
  const poseBefore = found !== null && app.poses ? app.poses.shown : null;

  /** Type a line in the console and press Enter. */
  const typed = async (line: string) => {
    consoleInput.value = line;
    consoleInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    consoleInput.value = "";
    consoleInput.blur();
    await nextFrames(4);
    ctx.step(line);
  };

  await app.open(SCENE);
  const scene = app.installed;
  if (!scene) throw new Error(`${SCENE} is not installed`);
  await typed("style cartoon");

  // The protein residues, those drawn as ribbon, and their atoms as uploaded.
  const R = scene.header.residues, protein = scene.header.categories.indexOf("protein");
  const isProtein = new Uint8Array(R);
  for (let i = 0; i < scene.header.atoms; i++) {
    const r = scene.residueIndex[i];
    if (r < R && scene.categories[i] === protein) isProtein[r] = 1;
  }
  const mesh = app.renderer.cartoon;
  const up = app.renderer.uploaded();
  if (!up) throw new Error("no atoms are uploaded");
  let residues = 0, drawn = 0, residueAtoms = 0, hiddenAtoms = 0;
  for (let r = 0; r < R; r++) {
    if (!isProtein[r]) continue;
    residues++;
    if (mesh && mesh.drawn[r]) drawn++;
  }
  for (let i = 0; i < scene.header.atoms; i++) {
    const r = scene.residueIndex[i];
    if (!mesh || r >= R || !mesh.drawn[r]) continue;
    residueAtoms++;
    if (up.atoms[i * 4 + 3] === 0) hiddenAtoms++;
  }

  // Clicks where each residue's CA is drawn, as a person would make them; then Escape.
  const ca = scene.header.names.atoms.indexOf("CA");
  const caOf = (resi: number): number => {
    for (let i = 0; i < scene.header.atoms; i++) {
      if (scene.atomNames[i] === ca && scene.residueNumbers[scene.residueIndex[i]] === resi) return i;
    }
    return -1;
  };
  const clicks: CartoonClick[] = [];
  for (const resi of CLICKED) {
    const i = caOf(resi);
    const rect = canvas.getBoundingClientRect();
    const at = i < 0 ? null : screenPosition(app.camera, scene.positions.subarray(i * 3, i * 3 + 3), rect.width,
      rect.height, app.targets.width / app.targets.height);
    if (!at) {
      clicks.push({ expected: resi, name: null, residue: null, label: null });
      continue;
    }
    const init = { button: 0, pointerId: 1, bubbles: true, clientX: rect.left + at[0], clientY: rect.top + at[1] };
    canvas.dispatchEvent(new PointerEvent("pointerdown", init));
    canvas.dispatchEvent(new PointerEvent("pointerup", init));
    await nextFrames(2);
    const atom = app.picked;
    clicks.push(atom === null
      ? { expected: resi, name: null, residue: null, label: null }
      : { expected: resi, name: scene.header.names.atoms[scene.atomNames[atom]] ?? null,
        residue: scene.residueNumbers[scene.residueIndex[atom]], label: atomLabel(scene, atom) });
  }
  ctx.step(`clicks on the ribbon of ${SCENE}`);
  window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
  await nextFrames(1);

  // The selection entered in the field, once the renderer has it marked; its centroid, as uploaded, on the offscreen
  // render's screen, and the crop around it, inside the image.
  const mask = selectAtoms(scene, SELECTION);
  const before = app.renderer.selections;
  await enterSelection(SELECTION);
  selectInput.blur(); // the keys the check sends next go to the view, not to the field
  await until(() => app.renderer.selections !== before, `selecting ${SELECTION}`);
  let atoms = 0;
  const sum: Vec3 = [0, 0, 0];
  for (let i = 0; i < scene.header.atoms; i++) {
    if (!mask[i]) continue;
    atoms++;
    for (let k = 0; k < 3; k++) sum[k] += up.atoms[i * 4 + k];
  }
  let x = WIDTH / 2, y = HEIGHT / 2;
  if (atoms > 0) {
    const centroid: Vec3 = [sum[0] / atoms, sum[1] / atoms, sum[2] / atoms];
    const ndc = transformPoint(app.camera.projection(WIDTH / HEIGHT), transformPoint(app.camera.view(), centroid));
    x = ((ndc[0] + 1) / 2) * WIDTH;
    y = ((1 - ndc[1]) / 2) * HEIGHT;
  }
  const clampTo = (v: number, max: number) => Math.min(Math.max(Math.round(v - CROP / 2), 0), max - CROP);
  const x0 = clampTo(x, WIDTH), y0 = clampTo(y, HEIGHT);
  const { renderer, camera } = app, look = app.looks[app.lookName];
  const marks = await renderer.renderPixels(camera, look, WIDTH, HEIGHT, SAMPLES, { marks: true });
  const plain = await renderer.renderPixels(camera, look, WIDTH, HEIGHT, SAMPLES, { marks: false });
  const exported = await renderer.renderPixels(camera, look, WIDTH, HEIGHT, SAMPLES); // as capture renders
  const light = { selection: SELECTION, atoms, size: CROP, marks: crop(marks, WIDTH, x0, y0),
    plain: crop(plain, WIDTH, x0, y0), export: crop(exported, WIDTH, x0, y0) };

  // Put back: the selection and the pick cleared, the base style, the scene found, then the dock, the field, the
  // console's input and the status line.
  await typed("pick none");
  await typed(`style ${styleBefore}`);
  if (found) await app.open(found);
  // A docking entry reopened shows its first pose: the pose shown before, shown again (its row clicked, as a person
  // would; already shown, the selection settles once it is drawn) and drawn, before the selection is put back on it.
  if (found && poseBefore !== null && app.poses) {
    const row = (Array.from($("pose-list").children) as HTMLElement[])
      .find((r) => Number(r.dataset.pose) === poseBefore);
    if (!row) throw new Error(`${found} reopened without a row for pose ${poseBefore}`);
    app.clearLastSelection();
    row.click();
    const selection = app.lastSelection;
    if (!selection) throw new Error(`clicking the row of pose ${poseBefore} started no pose selection`);
    const drawn = await selection;
    if (drawn !== poseBefore) throw new Error(`clicking the row of pose ${poseBefore} showed pose ${drawn}`);
    await app.renderer.device.queue.onSubmittedWorkDone(); // drawn means the GPU has finished drawing it
  }
  if (document.body.dataset.dock !== dockBefore) $("console-toggle").click();
  await until(() => {
    const view = $<HTMLCanvasElement>("view");
    return view.width === canvasBefore[0] && view.height === canvasBefore[1]
      && app.targets.width === canvasBefore[2] && app.targets.height === canvasBefore[3];
  }, "putting the dock back");
  // The selection active before, selected again on the scene found (entered in the field, as a person would).
  const back = app.installed;
  if (found && back && selectedBefore && selectedBefore.length === back.header.atoms) {
    const marked = app.renderer.selections;
    await enterSelection(selectionText(back, fieldBefore, selectedBefore));
    selectInput.blur();
    await until(() => app.renderer.selections !== marked, "selecting back");
  }
  selectInput.value = fieldBefore;
  selectResult.textContent = resultBefore;
  selectResult.classList.toggle("select-error", resultErrorBefore);
  consoleInput.value = consoleBefore;
  status.textContent = statusBefore;
  await nextFrames(10);

  ctx.report.cartoon = { scene: SCENE, residues, drawn, residue_atoms: residueAtoms, hidden_atoms: hiddenAtoms,
    clicks, light };
}
