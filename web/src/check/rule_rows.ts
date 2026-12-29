// Report key: rule_rows, checked by tools/gate_checks/rule_rows.py.
// The Item panel's style rule rows as layers, driven on the membrane as the named sets step leaves it (no rule beyond
// those reset, no selection, the console's input empty): `reset`, `hide protein`, `color #ff0000, ligand` and
// `draw licorice, ligand` typed; the rows ([label, on]) and the atoms `zoom` counts drawn; rule 1's box unticked, the
// rows and the atoms drawn again; rule 2's swatch set to #00ff00, rule 3's menu to ball & stick, row 3 dragged onto
// row 1, each with the rows after; a click on rule 2's label and the console's input then; Reset styles and the rows
// after; the console log's command lines of the step. It puts back what it changed: the console's input empty and
// left, the dock as it found it (the view the size it was), the base style and the status line as found, no selection.
import { $, nextFrames } from "../ui/dom.ts";
import type { CheckCtx } from "./context.ts";
import { restoreBaseStyle } from "./console.ts";
import { elementSpacefill } from "./opening.ts";
import { typeLine, WAIT_FRAMES } from "./page_state.ts";

/** A row: its label's text, and whether its box is ticked. */
type Row = [string, boolean];

export interface RuleRows {
  /** The rows after the three rules typed, then after each panel action. */
  rows_start: Row[];
  rows_off: Row[];
  rows_colour: Row[];
  rows_representation: Row[];
  rows_dragged: Row[];
  /** The atoms `zoom` counts drawn, with every rule on, then with rule 1 off (null: no count answered). */
  drawn_on: number | null;
  drawn_off: number | null;
  /** The console's input after a click on rule 2's label. */
  refilled: string;
  /** The rows after Reset styles. */
  after_reset: Row[];
  /** The console log's command lines of the step: their text, and whether marked console-panel. */
  log: { text: string; panel: boolean }[];
}

/** The scene the step drives: its three rules need a protein and a ligand (bar.ts drives the same one). */
const SCENE = "membrane";

/**
 * Drive the style rule rows on the membrane the named sets step leaves open, and record what they did; nothing
 * without the membrane (a check on other structures: no key, and the gate's rule_rows check asks for it).
 */
export async function checkRuleRows(ctx: CheckCtx): Promise<void> {
  const { app } = ctx;
  if (!app.scenes.some((s) => s.name === SCENE) || !app.installed) return;
  const status = $("status");
  const consoleLog = $("console-log");
  const consoleInput = $<HTMLInputElement>("console-input");
  const selectResult = $("select-result");
  const rulesList = $("style-rules");
  const statusBefore = status.textContent;
  const styleBefore = app.style;
  const dockBefore = document.body.dataset.dock;
  const view = $<HTMLCanvasElement>("view");
  const canvasBefore = [view.width, view.height, app.targets.width, app.targets.height];
  /** The log's lines before the step: those after are its own. */
  const logged = new Set(Array.from(consoleLog.children));

  const items = () => Array.from(rulesList.querySelectorAll<HTMLLIElement>(":scope > li"));
  const rows = (): Row[] => items().map((item): Row => [
    item.querySelector(".rule-label")?.textContent ?? "",
    item.querySelector<HTMLInputElement>("input.rule-on")?.checked ?? false]);
  /** The row numbered n (from 1). */
  const row = (n: number): HTMLLIElement => {
    const item = items()[n - 1];
    if (!item) throw new Error(`rule rows: no row ${n} of ${items().length}`);
    return item;
  };
  /** The atoms `zoom` counts drawn ('zoom · N atoms'), or null without a count. */
  const drawn = async (): Promise<number | null> => {
    const answer = await typeLine("zoom");
    const count = /(\d[\d,]*) atoms/.exec(answer.text ?? "");
    return answer.ok && count ? Number(count[1].replace(/,/g, "")) : null;
  };

  for (const line of ["reset", "hide protein", "color #ff0000, ligand", "draw licorice, ligand"]) {
    await typeLine(line);
    ctx.step(`type ${line}`);
    // `reset` gives the scene's opening style, cartoon by chain or by secondary structure: the rows are measured on
    // spacefill in the element scheme, as they were made for. Those lines are the scenario's, not the step's own:
    // typed off the log.
    if (line === "reset") await elementSpacefill(app);
  }
  const rowsStart = rows();
  const drawnOn = await drawn();
  ctx.step("type zoom");

  row(1).querySelector<HTMLInputElement>("input.rule-on")?.click();
  await nextFrames(2);
  ctx.step("untick rule 1");
  const rowsOff = rows();
  const drawnOff = await drawn();
  ctx.step("type zoom");

  const swatch = row(2).querySelector<HTMLInputElement>("input.rule-color");
  if (swatch) {
    swatch.value = "#00ff00";
    swatch.dispatchEvent(new Event("input", { bubbles: true }));
    swatch.dispatchEvent(new Event("change", { bubbles: true }));
    await nextFrames(2);
    ctx.step("rule 2's colour #00ff00");
  }
  const rowsColour = rows();

  const menu = row(3).querySelector<HTMLSelectElement>("select.rule-representation");
  if (menu) {
    menu.value = "ballstick";
    menu.dispatchEvent(new Event("change", { bubbles: true }));
    await nextFrames(2);
    ctx.step("rule 3's representation ballstick");
  }
  const rowsRepresentation = rows();

  const dataTransfer = new DataTransfer();
  const drag = (target: Element, type: string) =>
    target.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer }));
  const from = row(3), onto = row(1);
  drag(from, "dragstart");
  drag(onto, "dragover");
  drag(onto, "drop");
  drag(from, "dragend");
  await nextFrames(2);
  ctx.step("drag row 3 onto row 1");
  const rowsDragged = rows();

  row(2).querySelector<HTMLElement>(".rule-label")?.click();
  await nextFrames(2);
  ctx.step("click rule 2's label");
  const refilled = consoleInput.value;

  $("style-reset").click();
  await nextFrames(2);
  ctx.step("click Reset styles");
  const afterReset = rows();

  const log = Array.from(consoleLog.querySelectorAll<HTMLElement>(".console-command"))
    .filter((line) => !logged.has(line))
    .map((line) => ({ text: line.textContent ?? "", panel: line.classList.contains("console-panel") }));

  // What it changed put back: the console's input empty and left, the base style (Reset gives the default), no
  // selection, the dock as it was (the label's click shows the console) with the view the size it was, the status line.
  consoleInput.value = "";
  consoleInput.blur();
  await restoreBaseStyle(app, styleBefore);
  if (selectResult.textContent !== "") await typeLine("pick none");
  if (document.body.dataset.dock !== dockBefore) {
    $("console-toggle").click();
    for (let i = 0; view.width !== canvasBefore[0] || view.height !== canvasBefore[1]
      || app.targets.width !== canvasBefore[2] || app.targets.height !== canvasBefore[3]; i++) {
      if (i >= WAIT_FRAMES) throw new Error(`putting the dock back: the view not resized after ${WAIT_FRAMES} frames`);
      await nextFrames(1);
    }
  }
  status.textContent = statusBefore;
  await nextFrames(4);

  const result: RuleRows = { rows_start: rowsStart, rows_off: rowsOff, rows_colour: rowsColour,
    rows_representation: rowsRepresentation, rows_dragged: rowsDragged, drawn_on: drawnOn, drawn_off: drawnOff,
    refilled, after_reset: afterReset, log };
  // A key of its own, after the ones CheckReport names.
  Object.assign(ctx.report, { rule_rows: result });
}
