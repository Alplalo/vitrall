// Report keys: styles, styles_next, checked by tools/gate_checks/styles.py (gpu --poses).
// Styles per selection: each rule applied through the panel on its selection, entered in the field; what was drawn
// on the pose shown, then again on the next pose.
import { build, type RuleSetting } from "../core/palette.ts";
import { $, nextFrames } from "../ui/dom.ts";
import type { CheckCtx } from "./context.ts";
import type { PoseBrowser } from "./poses.ts";
import { enterSelection } from "./selections.ts";

/** The rules applied through the panel, in order, each on its selection. */
const STYLE_RULES: (RuleSetting & { text: string })[] = [
  { kind: "show", value: false, text: "not (byres within 6 of resn UNL)" },
  { kind: "representation", value: "ballstick", text: "resn UNL" },
  { kind: "color", value: [240, 150, 44], text: "resn UNL and elem C" },
  { kind: "color", value: [51, 102, 255], text: "chain A and resi 189" },
  { kind: "show", value: true, text: "chain A and resi 57" },
  { kind: "representation", value: "spacefill", text: "resn UNL and elem N" },
];

/** The rules, and what was last passed to the renderer for the pose drawn now. */
export function recordStyles(ctx: CheckCtx, browser: PoseBrowser): Record<string, unknown> {
  const { app } = ctx;
  const scene = app.installed, up = app.renderer.uploaded();
  if (!scene || !up) throw new Error(`${browser.scene} has nothing drawn`);
  const n = scene.header.atoms;
  return { scene: browser.scene, pose: browser.poses.shown,
    base: { representation: app.style.representation, color: app.style.color, showWater: app.style.showWater,
      showIons: app.style.showIons, showHydrogens: app.style.showHydrogens },
    rules: app.rules.map((rule) => [rule.kind, rule.kind === "color" ? [...rule.value] : rule.value, rule.text]),
    radii: Array.from({ length: n }, (_, i) => up.atoms[i * 4 + 3]), sticks: Array.from(up.sticks),
    rgb: Array.from(up.colors, (c) => c & 0xFFFFFF), base_rgb: Array.from(build(scene, app.style).colors, (c) => c & 0xFFFFFF) };
}

/** Apply the style rules through the panel and record what was drawn; then step to the next pose and record it
 * again. */
export async function checkStyles(ctx: CheckCtx, browser: PoseBrowser): Promise<void> {
  const { app } = ctx;
  const selectInput = $<HTMLInputElement>("select-input");
  const showButton = $<HTMLButtonElement>("select-show");
  const hideButton = $<HTMLButtonElement>("select-hide");
  const colorInput = $<HTMLInputElement>("select-color");
  for (const rule of STYLE_RULES) {
    await enterSelection(rule.text);
    if (rule.kind === "show") {
      (rule.value ? showButton : hideButton).click();
    } else if (rule.kind === "representation") {
      $(`representation-${rule.value}`).click();
    } else if (rule.kind === "color") {
      colorInput.value = app.hexColor(rule.value);
      colorInput.dispatchEvent(new Event("change"));
    }
  }
  selectInput.blur();
  await nextFrames(2);
  ctx.report.styles = recordStyles(ctx, browser);
  await browser.next("ArrowDown after the style rules");
  ctx.report.styles_next = recordStyles(ctx, browser);
}
