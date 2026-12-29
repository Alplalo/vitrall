// Report key: console, checked by tools/gate_checks/console.py (gpu --poses).
// The console, on the pose drawn: commands typed and entered as a person would, each with the log's last line; the
// history walked; and the rule list's remove button pressed. It puts back the base style it found (its `reset` resets it).
import { $, nextFrames } from "../ui/dom.ts";
import type { CheckCtx } from "./context.ts";
import { elementSpacefill } from "./opening.ts";
import { typeLine, typeUnlogged } from "./page_state.ts";
import type { PoseBrowser } from "./poses.ts";
import { recordStyles } from "./styles.ts";

/** Drive the console on the pose drawn, and record what it answered and what it changed. */
export async function checkConsole(ctx: CheckCtx, browser: PoseBrowser): Promise<void> {
  const { app } = ctx;
  const styleBefore = app.style;
  const selectInput = $<HTMLInputElement>("select-input");
  const selectResult = $("select-result");
  const rulesList = $("style-rules");
  const consoleLog = $("console-log");
  const consoleInput = $<HTMLInputElement>("console-input");
  const responses: Record<string, string | null> = {};
  const enterCommandText = async (text: string) => {
    consoleInput.focus();
    consoleInput.value = text;
    consoleInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    await nextFrames(2);
    responses[text] = consoleLog.lastElementChild?.textContent ?? null;
  };
  /** The styles as recordStyles gives them, without the scene and the pose. */
  const drawnStyles = () => {
    const { base, rules, radii, sticks, rgb, base_rgb } = recordStyles(ctx, browser);
    return { base, rules, radii, sticks, rgb, base_rgb };
  };
  for (const text of ["reset", "hide not (byres within 5 of resn UNL)", "draw ballstick, resn UNL",
    "color orange, resn UNL and elem C", "Color #3366FF, chain A and resi 189", "show chain A and resi 57", "remove 4",
    "zoom resn UNL", "select byres within 4 of resn UNL"]) {
    await enterCommandText(text);
    // `reset` gives the docking's opening style, cartoon by chain or by secondary structure: the commands after it run
    // on spacefill in the element scheme, as they were made for. (Typed for the scenario, off the log.)
    if (text === "reset") await elementSpacefill(app);
  }
  const afterGood = { ...drawnStyles(), target: [...app.camera.target],
    panel: { text: selectInput.value, result: selectResult.textContent } };
  for (const text of ["hide", "hide resn", "colour red, all", "color red resn UNL", "color , resn UNL",
    "draw sticks, all", "remove 9", "remove x", "reset now", "zoom (", "select"]) {
    await enterCommandText(text);
  }
  const rulesAfterBad = drawnStyles().rules;
  const targetAfterBad = [...app.camera.target];
  const historyWalk: string[] = [];
  consoleInput.focus();
  for (const key of ["ArrowUp", "ArrowUp", "ArrowDown"]) {
    consoleInput.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
    historyWalk.push(consoleInput.value);
  }
  consoleInput.blur();
  rulesList.querySelector<HTMLButtonElement>("li button.remove-rule")?.click();
  await nextFrames(2);
  ctx.report.console = { pose: browser.poses.shown, responses, after_good: afterGood, rules_after_bad: rulesAfterBad,
    target_after_bad: targetAfterBad, history: historyWalk, after_remove: drawnStyles() };
  await restoreBaseStyle(app, styleBefore);
}

/**
 * `reset` gives the base style back as the scene's opening style: put back the one a step found, as typed
 * lines. The scheme, which `reset` now changes too (cartoon by chain or by secondary structure, where it gave the
 * element scheme before), is put back off the log (typeUnlogged): the scenario's line, not a step's, so that the
 * console's log, which later steps measure, reads as it did.
 */
export async function restoreBaseStyle(app: CheckCtx["app"], before: CheckCtx["app"]["style"]): Promise<void> {
  const style = () => app.style;
  if (style().showWater !== before.showWater) await typeLine(`water ${before.showWater ? "on" : "off"}`);
  if (style().showIons !== before.showIons) await typeLine(`ions ${before.showIons ? "on" : "off"}`);
  if (style().showHydrogens !== before.showHydrogens) await typeLine(`hydrogens ${before.showHydrogens ? "on" : "off"}`);
  if (style().representation !== before.representation) await typeLine(`style ${before.representation}`);
  if (style().color !== before.color) await typeUnlogged(`scheme ${before.color}`);
}
