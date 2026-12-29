// Report key: selection_chips, checked by tools/gate_checks/chips.py.
// The left panel's Select, driven by clicks on the membrane (opened as the light step opens it), with the selection
// cleared: its buttons as drawn; #select-result after a click on Lipids, a Shift+click on Water, a click on Ligand (and on
// All of them, in the list it opens when there are several); the console log's command lines (the panel's marked
// console-panel); and the input after a click on the logged `> select lipid`.
// It runs just before the light step and leaves what that step and the report read as it found them: the selection
// cleared (with [, select back), the console's input empty, the selection field, the status line and the dock (so the
// canvas size) as they were. The membrane stays open.
import { $, nextFrames } from "../ui/dom.ts";
import type { CheckCtx } from "./context.ts";
import { openAgain } from "./opening.ts";
import { typeLine } from "./page_state.ts";

/** The scene opened. */
const SCENE = "membrane";
/** The most frames the check waits for the view to be resized as it was, and the most [ pressed to clear. */
const WAIT_FRAMES = 600;
const MOST_BACKS = 30;

export interface SelectionChips {
  scene: string;
  /** Each button drawn: its words, the atoms its title counts (0 for one greyed), in order. */
  chips: [string, number][];
  after_click: string | null;
  after_shift: string | null;
  after_ligand: string | null;
  /** The console log's command lines, typed and echoed: their text, and whether marked console-panel. */
  log: { text: string; panel: boolean }[];
  /** The console's input after a click on the logged `> select lipid`. */
  refilled: string | null;
}

/** Open the membrane, if the server lists it, click its Select buttons, and record what they did. */
export async function checkSelectionChips(ctx: CheckCtx): Promise<void> {
  const { app } = ctx;
  if (!app.scenes.some((s) => s.name === SCENE)) return;
  const status = $("status");
  const selectInput = $<HTMLInputElement>("select-input");
  const selectResult = $("select-result");
  const consoleLog = $("console-log");
  const consoleInput = $<HTMLInputElement>("console-input");
  const statusBefore = status.textContent;
  const fieldBefore = selectInput.value;
  const dockBefore = document.body.dataset.dock;
  const viewBefore = $<HTMLCanvasElement>("view");
  const canvasBefore = [viewBefore.width, viewBefore.height, app.targets.width, app.targets.height];

  await openAgain(app, SCENE); // started anew: no selection
  if (!app.installed) throw new Error(`${SCENE} is not installed`);
  await nextFrames(2);

  const chipButtons = () => Array.from(document.querySelectorAll<HTMLButtonElement>("#quick-chips button"));
  const labelOf = (button: HTMLButtonElement) => button.firstChild?.textContent ?? "";
  const chips = chipButtons().map((button): [string, number] =>
    [labelOf(button), button.disabled ? 0 : Number(/(\d+) (atoms|ligands)/.exec(button.title)?.[1] ?? 0)]);
  /** Click the chip labelled `label` (with Shift or not) and return the selection's result line then; null if there
   * is no such chip. */
  const clickChip = async (label: string, shift = false): Promise<string | null> => {
    const button = chipButtons().find((b) => labelOf(b) === label);
    if (!button) return null;
    button.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, shiftKey: shift }));
    await nextFrames(2);
    if (button.getAttribute("aria-expanded") === "true") {
      document.querySelector<HTMLElement>(".menu.hung [role=menuitem]")?.click(); // All of them
      await nextFrames(2);
    }
    ctx.step(`${shift ? "shift+click" : "click"} chip ${label}`);
    return selectResult.textContent;
  };
  const afterClick = await clickChip("Lipids");
  const afterShift = await clickChip("Water", true);
  const afterLigand = await clickChip("Ligand");

  const commandLines = () => Array.from(consoleLog.querySelectorAll<HTMLElement>(".console-command"));
  const log = commandLines().map((line) => ({ text: line.textContent ?? "",
    panel: line.classList.contains("console-panel") }));
  // The latest `> select lipid` logged (this step's), clicked: its line comes back to the input.
  const lipidLine = commandLines().reverse().find((line) => line.textContent === "> select lipid");
  let refilled: string | null = null;
  if (lipidLine) {
    lipidLine.click();
    await nextFrames(2);
    refilled = consoleInput.value;
    ctx.step("click the logged select lipid");
  }

  // The input emptied and left; the selection cleared as a person would, with [ (select back) until there is none.
  consoleInput.value = "";
  consoleInput.blur();
  for (let i = 0; selectResult.textContent !== ""; i++) {
    if (i >= MOST_BACKS) throw new Error(`clearing the selection: still '${selectResult.textContent}' after ${i} [`);
    const before = selectResult.textContent;
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "[", bubbles: true, cancelable: true }));
    await nextFrames(2);
    // With no history left behind a selection, [ changes nothing, and `pick none` clears it.
    if (selectResult.textContent === before) await typeLine("pick none");
  }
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
  selectInput.value = fieldBefore;
  status.textContent = statusBefore;
  await nextFrames(4);

  ctx.report.selection_chips = { scene: SCENE, chips, after_click: afterClick, after_shift: afterShift,
    after_ligand: afterLigand, log, refilled };
}
