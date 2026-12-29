// Report key: labels, checked by tools/gate_checks/labels.py.
// The names of the first, middle and last atoms of each scene installed, by scene name.
import { atomLabel } from "../core/scene.ts";
import type { CheckCtx } from "./context.ts";

/** Record the labels of the scene installed now under `name` (nothing if no scene is installed). */
export function recordLabels(ctx: CheckCtx, name: string): void {
  const scene = ctx.app.installed;
  if (!scene) return;
  const n = scene.header.atoms;
  ctx.report.labels[name] = [0, Math.floor(n / 2), n - 1].map((i) => atomLabel(scene, i));
}
