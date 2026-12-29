// Report key: poses, checked by tools/gate_checks/poses.py (gpu --poses).
// The poses: opened and browsed as a person would (every row clicked, the first again, ArrowDown and ArrowUp); then,
// on the pose drawn, the labels, a picking session, the selections and Zoom, the style rules and the console.
import { $ } from "../ui/dom.ts";
import { checkConsole } from "./console.ts";
import type { CheckCtx } from "./context.ts";
import type { CheckPoses } from "./harness.ts";
import { recordLabels } from "./labels.ts";
import { typeUnlogged } from "./page_state.ts";
import { pickSession } from "./picks.ts";
import { POSE_SELECTIONS, selectionSession, zoom } from "./selections.ts";
import { checkStyles } from "./styles.ts";

/** The poses open in the view, browsed as a person would. */
export interface PoseBrowser {
  /** The poses scene's name. */
  readonly scene: string;
  readonly poses: CheckPoses;
  /** The pose shown after each selection, in order. */
  readonly shown: number[];
  /** The longest a selection took to be drawn, in ms. */
  readonly maxPoseMs: number;
  /** The pose list's rows, in their order. */
  rows(): HTMLElement[];
  /** Start a selection as a person would (a click or a key), and wait for the pose it asked for to be drawn. */
  act(start: () => void, want: number, what: string): Promise<void>;
  /** Press ArrowDown, as a person would, and wait for the next pose in the list's order to be drawn. */
  next(what: string): Promise<void>;
}

function poseBrowser(ctx: CheckCtx, scene: string, b: CheckPoses): PoseBrowser {
  const { app } = ctx;
  const poseListBox = $("pose-list");
  const shown: number[] = [];
  let maxPoseMs = 0;
  const act = async (start: () => void, want: number, what: string) => {
    app.clearLastSelection();
    const begun = performance.now();
    start();
    const selection = app.lastSelection;
    if (!selection) throw new Error(`${what} started no pose selection`);
    const drawn = await selection;
    if (drawn !== want) throw new Error(`${what} showed pose ${drawn}, expected pose ${want}`);
    await app.renderer.device.queue.onSubmittedWorkDone(); // drawn means the GPU has finished drawing it
    shown.push(b.shown);
    maxPoseMs = Math.max(maxPoseMs, performance.now() - begun);
  };
  const rows = () => Array.from(poseListBox.children) as HTMLElement[];
  const next = async (what: string) => {
    const order = rows().map((row) => Number(row.dataset.pose));
    const want = order[Math.min(order.indexOf(b.requested) + 1, order.length - 1)];
    await act(() => window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", cancelable: true })), want,
      what);
  };
  return { scene, poses: b, shown, get maxPoseMs() { return maxPoseMs; }, rows, act, next };
}

/**
 * Put the docking open in the style its steps were made for: the element scheme (`scheme element`) and licorice
 * (`style licorice`), each typed off the log (typeUnlogged) when the style is another; throws unless answered.
 */
async function restoreDocking(app: CheckCtx["app"]): Promise<void> {
  for (const [now, want, line] of [[() => app.style.color, "element", "scheme element"],
    [() => app.style.representation, "licorice", "style licorice"]] as const) {
    if (now() === want) continue;
    const answer = await typeUnlogged(line);
    if (!answer.ok || now() !== want) {
      throw new Error(`\`${line}\` on the docking answered ${JSON.stringify(answer.text)}`);
    }
  }
}

/** Open the poses scene, if the server lists one, browse its poses, and check the other features on it. */
export async function checkPoses(ctx: CheckCtx): Promise<void> {
  const { app } = ctx;
  const poseText = $("pose-label");
  const posesScene = app.scenes.find((s) => s.kind === "poses");
  if (!posesScene) return;
  await app.open(posesScene.name, { fresh: true });
  // Started anew, the docking is drawn as cartoon (by chain or by secondary structure), its pose as
  // licorice over the ribbon: its steps were made for it all as licorice in the element scheme, as a docking opened
  // before. Typed for the scenario, off the log; the camera, framed on the pose whatever the style, is left as it is.
  await restoreDocking(app);
  const b = app.poses; // set by open()
  if (!b) throw new Error(`${posesScene.name} opened without its poses`);
  const browser = poseBrowser(ctx, posesScene.name, b);
  const { rows, act, shown } = browser;
  for (const row of rows()) await act(() => row.click(), Number(row.dataset.pose), `clicking row ${row.dataset.pose}`);
  const firstRow = rows()[0];
  await act(() => firstRow.click(), Number(firstRow.dataset.pose), "clicking the first row again");
  for (const [key, by] of [["ArrowDown", 1], ["ArrowUp", -1]] as const) {
    const order = rows().map((row) => Number(row.dataset.pose));
    const want = order[Math.min(Math.max(order.indexOf(b.requested) + by, 0), order.length - 1)];
    await act(() => window.dispatchEvent(new KeyboardEvent("keydown", { key, cancelable: true })), want, key);
  }
  recordLabels(ctx, posesScene.name); // the receptor and the pose drawn now
  await pickSession(ctx, posesScene.name);
  // A copy: the ArrowDown after the style rules comes later and adds its pose to `shown`.
  ctx.report.poses = { scene: posesScene.name, count: b.list.count, shown: [...shown], atoms: b.loaded.scene.header.atoms,
    max_pose_ms: browser.maxPoseMs, label: poseText.textContent, representation: app.style.representation,
    target: [...app.camera.target], extent: app.camera.extent, distance: app.camera.distance };
  selectionSession(ctx, posesScene.name, POSE_SELECTIONS);
  await zoom(ctx);
  await checkStyles(ctx, browser);
  await checkConsole(ctx, browser);
}
