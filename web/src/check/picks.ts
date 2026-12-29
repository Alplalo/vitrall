// Report key: picks, checked by tools/gate_checks/picks.py.
// Picking sessions: clicks on the scene installed, as a person would make them, and what each picked and showed.
import { screenPosition } from "../core/pick.ts";
import { atomLabel } from "../core/scene.ts";
import { $, nextFrames } from "../ui/dom.ts";
import type { CheckCtx } from "./context.ts";

/** Click the scene installed now at set places (and, on a poses scene, on each atom of the pose drawn), then press
 * Escape; record the session under `name`. */
export async function pickSession(ctx: CheckCtx, name: string): Promise<void> {
  const { app } = ctx;
  const canvas = $<HTMLCanvasElement>("view");
  const pickTag = $("pick-tag");
  const pickPanel = $("pick-panel");
  const pickedText = $("picked");
  const scene = app.installed;
  if (!scene) return;
  const rect = canvas.getBoundingClientRect();
  const w = rect.width, h = rect.height;
  // On a poses scene, each atom of the pose drawn (after the receptor's atoms) is then clicked where it is drawn.
  const posePoints = (): [number, number][] => {
    const b = app.poses;
    if (!b || b.loaded.scene !== scene) return [];
    const points: [number, number][] = [];
    for (let i = b.receptor ? b.receptor.header.atoms : 0; i < scene.header.atoms; i++) {
      const at = screenPosition(app.camera, scene.positions.subarray(i * 3, i * 3 + 3), w, h, app.targets.width / app.targets.height);
      if (at) points.push(at);
    }
    return points;
  };
  const session = { scene: name, css: [w, h], aspect: app.targets.width / app.targets.height,
    camera: { target: [...app.camera.target], rotation: [...app.camera.rotation], distance: app.camera.distance, fovY: app.camera.fovY,
      near: app.camera.clip()[0] },
    style: { representation: app.style.representation, showWater: app.style.showWater, showIons: app.style.showIons,
      showHydrogens: app.style.showHydrogens },
    clicks: [] as Record<string, unknown>[], cleared: false };
  // Three heavy atoms of a molecule (not water, not an ion) are also clicked where they are drawn, so that some clicks
  // hit an atom whatever the canvas's size and shape.
  const atomPoints = (): [number, number][] => {
    const skip = new Set(["water", "ion"].map((c) => scene.header.categories.indexOf(c)).filter((k) => k >= 0));
    const points: [number, number][] = [];
    for (let i = 0; i < scene.header.atoms && points.length < 3; i++) {
      if (scene.elements[i] <= 1 || skip.has(scene.categories[i])) continue;
      const at = screenPosition(app.camera, scene.positions.subarray(i * 3, i * 3 + 3), w, h, app.targets.width / app.targets.height);
      if (at && at[0] > 0 && at[0] < w && at[1] > 0 && at[1] < h) points.push(at);
    }
    return points;
  };
  const points: [number, number][] = [[0.5 * w, 0.5 * h], [0.3 * w, 0.5 * h], [0.7 * w, 0.45 * h], [0.5 * w, 0.3 * h], [3, 3],
    ...atomPoints(), ...posePoints()];
  for (const [x, y] of points) {
    const at = canvas.getBoundingClientRect();
    const init = { button: 0, pointerId: 1, bubbles: true, clientX: at.left + x, clientY: at.top + y };
    canvas.dispatchEvent(new PointerEvent("pointerdown", init));
    canvas.dispatchEvent(new PointerEvent("pointerup", init));
    await nextFrames(2);
    const atom = app.picked;
    session.clicks.push({ x, y, atom, label: atom === null ? null : atomLabel(scene, atom),
      tag: pickTag.hidden ? null : pickTag.textContent, panel: pickPanel.hidden ? "" : pickedText.textContent });
  }
  window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
  await nextFrames(1);
  session.cleared = app.picked === null && pickTag.hidden === true && pickPanel.hidden === true;
  ctx.report.picks.push(session);
}
