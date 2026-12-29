// Report keys: selections, selection_panel, selection_zoom, checked by tools/gate_checks/selections.py.
// Selections evaluated on the scene installed, the panel's line for one entered in the field, and Zoom on one.
import { SelectionError, selectAtoms } from "../core/select.ts";
import { $, nextFrames } from "../ui/dom.ts";
import type { CheckCtx } from "./context.ts";

/** The selections evaluated on the first scene. */
export const FIRST_SCENE_SELECTIONS = ["protein", "water", "resn WAT and name O", "RESN WAT AND NAME O",
  "name CA and resi 1-100", "resi -5-3", "elem P", "not water and not lipid", "resn MOL NDP", "ligand or ion",
  "byres (within 4 of resn MOL)", "within 5 of resn NDP and not resn NDP", "(resn PIMA or resn PIMD) and elem P",
  "index 0-9 or index 494760-494768", "name C2*", "all", "none", "within 3 of protein"];
/** The selections evaluated on the poses scene. */
export const POSE_SELECTIONS = ["resn UNL", "byres within 4 of resn UNL", "chain A and resi 189",
  "within 3.5 of (resn UNL and elem N)", "ligand", "elem n", "not protein"];
/** Selections that must fail, evaluated after each session's own. */
const BAD_SELECTIONS = ["", "resn", "within of protein", "within 5 protein", "(protein", "protein and", "foo",
  "resi 1-x", "protein )"];

/** Evaluate each selection with selectAtoms on the scene installed, and record what it selected (or why it failed)
 * under `name`. */
export function selectionSession(ctx: CheckCtx, name: string, texts: string[]): void {
  const scene = ctx.app.installed;
  if (!scene) return;
  // A scene with two sessions (the first scene, also browsed as poses) keeps the items of both.
  const items = (ctx.report.selections[name] ??= {});
  for (const text of [...texts, ...BAD_SELECTIONS]) {
    const begun = performance.now();
    try {
      const mask = selectAtoms(scene, text);
      const ms = performance.now() - begun;
      let count = 0, sum = 0, hash = 0;
      for (let i = 0; i < scene.header.atoms; i++) {
        if (!mask[i]) continue;
        count++;
        sum += i;
        hash = (hash + (Math.imul(i, 2654435761 | 0) >>> 0)) >>> 0;
      }
      items[text] = { count, sum, hash, ms };
    } catch (e) {
      const ms = performance.now() - begun;
      if (!(e instanceof SelectionError)) throw e;
      items[text] = { error: e.message, position: e.position, ms };
    }
  }
}

/** Type a selection in the field and press Enter, as a person would. */
export async function enterSelection(text: string): Promise<void> {
  const selectInput = $<HTMLInputElement>("select-input");
  selectInput.focus();
  selectInput.value = text;
  selectInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  await nextFrames(2);
}

/** Enter a selection in the field and record the panel's line for it. */
export async function panelLine(ctx: CheckCtx): Promise<void> {
  await enterSelection("resn WAT and name O");
  ctx.report.selection_panel = { text: "resn WAT and name O", result: $("select-result").textContent };
  $<HTMLInputElement>("select-input").blur(); // the keys the check sends next go to the view, not to the field
}

/** Enter the ligand's selection, press Zoom and record where the camera looks. */
export async function zoom(ctx: CheckCtx): Promise<void> {
  const { app } = ctx;
  await enterSelection("resn UNL");
  $<HTMLButtonElement>("select-zoom").click();
  await nextFrames(2);
  ctx.report.selection_zoom = { text: "resn UNL", target: [...app.camera.target] };
  $<HTMLInputElement>("select-input").blur();
  await nextFrames(10);
}
