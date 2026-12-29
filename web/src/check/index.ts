// The `vitrall check` scenario: the interactive view used through its panel as a person would, then a report of what
// happened and an image of what it looks like, posted to `vitrall check`. Each feature is a module of its own here,
// as the gate's checks are in tools/gate_checks; this file keeps their order.
// Only types come from the renderer (through the handle): it loads only once the browser has WebGPU.
import { checkSelectionBar } from "./bar.ts";
import { checkBarLayout } from "./bar_layout.ts";
import { postReport, pressButtons, timeOrbit } from "./basics.ts";
import { checkCartoon } from "./cartoon.ts";
import { checkClipped } from "./clipped.ts";
import { checkSelectionChips } from "./chips.ts";
import { type CheckCtx, checkContext } from "./context.ts";
import { checkEdges } from "./edges.ts";
import { checkFileDrop } from "./file_drop.ts";
import { checkLayoutFit } from "./fit.ts";
import type { CheckApp } from "./harness.ts";
import { checkInspectorLayout } from "./inspector_layout.ts";
import { checkInteractionsFold } from "./interactions_fold.ts";
import { checkKit } from "./kit.ts";
import { recordLabels } from "./labels.ts";
import { checkSelectionLight } from "./light.ts";
import { checkMotion } from "./motion.ts";
import { checkNamedSets } from "./named_sets.ts";
import { checkObjects } from "./objects.ts";
import { checkObjectsTrajectory } from "./objects_trajectory.ts";
import { recordOpening } from "./opening.ts";
import { checkOpacityPanel } from "./opacity_panel.ts";
import { checkOrbital } from "./orbital.ts";
import { postPageCapture } from "./page_capture.ts";
import { pickSession } from "./picks.ts";
import { checkPoses } from "./poses.ts";
import { checkRuleRows } from "./rule_rows.ts";
import { checkRulesFold } from "./rules_fold.ts";
import { FIRST_SCENE_SELECTIONS, panelLine, selectionSession } from "./selections.ts";
import { checkSkinRegions } from "./skin_regions.ts";
import { checkTexts } from "./texts.ts";
import { checkTrajectory } from "./trajectory.ts";

/** Run the scenario on the view, once its first scene is open; `check` names the report and the image. */
export async function runCheck(app: CheckApp, check: string): Promise<void> {
  const ctx = checkContext(app, check);
  /** The scene the view opened first, as it chose it. */
  const first = app.scenes.find((s) => s.kind !== "plan");
  if (first) {
    // The style it opened with (cartoon, by chain or by secondary structure), recorded; then spacefill in the element
    // scheme, the drawing the steps below were made for.
    await recordOpening(ctx);
    recordLabels(ctx, first.name);
    await pickSession(ctx, first.name);
    selectionSession(ctx, first.name, FIRST_SCENE_SELECTIONS);
    await panelLine(ctx);
  }
  await pressButtons(ctx);
  await timeOrbit(ctx);
  await checkOrbital(ctx);
  await checkTrajectory(ctx);
  await checkPoses(ctx);
  // The image is the view as the poses step leaves it: captured now, and posted (with the time it took) once the
  // objects steps, which open other scenes, have run.
  const started = performance.now();
  const png = await app.renderer.capture(app.camera, app.looks[app.lookName], 1600, 900, 32);
  const captureMs = performance.now() - started;
  await checkObjects(ctx);
  await checkObjectsTrajectory(ctx);
  // The left panel's Select and the console's echo, on the membrane: it leaves the selection cleared and the console's input, the selection field, the status line and the dock as it found them.
  await checkSelectionChips(ctx);
  // The named sets, in the console, the field and the menu Select, on the membrane as the chips step leaves it: it leaves
  // no set and no selection, the console's input empty, and the selection field and the status line as found.
  await checkNamedSets(ctx);
  // The style rule rows as layers, on the membrane as the named sets step leaves it: it leaves the rules reset, the
  // base style, the dock and the status line as it found them, no selection, and the console's input empty.
  await checkRuleRows(ctx);
  // The selection bar's controls, with a selection on the membrane and without: it leaves the rules reset, no
  // selection, and the console's input, the selection field, the colour input and the status line as it found them.
  await checkSelectionBar(ctx);
  // Every skin's (taller, the one skin) selection bar measured, a long count in it: it ends on the
  // skin it found, the layout, dock and view as they were, no selection, and the console's input, the selection field
  // and the status line as they were.
  await checkLayoutFit(ctx);
  // The page's own checks, each on the scene the fit step leaves open (the membrane), none logging a step: each puts
  // back the skin, layout, dock, inspector, scene, the style's representation and the texts it found, and leaves no
  // selection. Stale texts, numbers and the console's scroll; the selection bar's slots in five states; the inspector
  // beside the view; no text cut (with a selection, a pick and a long style rule, all taken away again); one visual
  // system in the one theme, Paper; every skin whole. Each measures taller, the one skin.
  await checkTexts(ctx);
  await checkBarLayout(ctx);
  await checkInspectorLayout(ctx);
  await checkClipped(ctx);
  await checkKit(ctx);
  await checkSkinRegions(ctx);
  // It leaves the membrane open, framed as opening it framed it (no scene or camera put back), the selection cleared,
  // the marks, look, selection field and status line as they were. A step added after it restores what it needs.
  await checkSelectionLight(ctx);
  // The shading while the camera turns, on the membrane as the light's step leaves it: rendered offscreen on copies of
  // the camera, it changes nothing in the view and logs no step.
  await checkMotion(ctx);
  // The edges smoothed, on the membrane as the motion step leaves it: rendered offscreen on a copy of the camera, it
  // changes nothing in the view and logs no step.
  await checkEdges(ctx);
  // The Trp-cage as cartoon, clicked and lit; it puts back the base style, no selection or pick, the scene it found
  // (opened again), and the selection field, console's input, status line and dock.
  await checkCartoon(ctx);
  // Files dropped on the window, beside the scene the cartoon step leaves open; it logs no step
  // and leaves the view and the status line as it found them, with one more scene in the list.
  await checkFileDrop(ctx);
  // After every other step has recorded its key, so that none's log or values move: the Opacity slider and the
  // opacity rows on the membrane; it puts back the base style, no selection, the field, the input and the status line.
  await checkOpacityPanel(ctx);
  // After the opacity step: the Style rules section folded and opened on the membrane; it leaves no rule, the
  // base style, the section open with nothing stored, and the field, the input and the status line as found.
  await checkRulesFold(ctx);
  // Last, after the Style rules fold: the Interactions section folded and opened on the membrane, interactions drawn;
  // it leaves none drawn, no rule, the base style, no selection, the section open with nothing stored, and the field,
  // the input and the status line as found.
  await checkInteractionsFold(ctx);
  // The whole page as the check leaves it, panel and view (check-page.png): no key, no step.
  await postPageCapture(ctx);
  await postReport(retainedImage(ctx, png, captureMs));
}

/** The context with the image already captured: postReport posts it, and records the time its capture took. */
function retainedImage(ctx: CheckCtx, png: Blob, captureMs: number): CheckCtx {
  const { app } = ctx;
  const renderer = Object.create(app.renderer, {
    capture: { value: async () => png },
  }) as CheckApp["renderer"];
  const view = Object.create(app, { renderer: { value: renderer } }) as CheckApp;
  const report = new Proxy(ctx.report, {
    set(target, key, value) {
      return Reflect.set(target, key, key === "capture_ms" ? captureMs : value);
    },
  });
  return { ...ctx, app: view, report };
}
