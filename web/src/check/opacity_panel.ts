// Report key: opacity_panel, checked by tools/gate_checks/opacity_panel.py.
// The Item panel's Opacity slider and the opacity rules' rows, driven on the membrane as a person would,
// after every other step has recorded its key (so no other key's log or values move): the slider as it stands before
// any rule (its range, value, percent, parts and caption); `ligand` entered in the selection field, the part set
// to Atoms and the slider to 40 (input and change events: `opacity 40, selected, atoms`), the ligand's largest atom
// rendered offscreen before and after, framed alone; the slider set to 60 (it rewrites that rule: `rule 1 = opacity
// 60, ligand, atoms`); the row's own range set to 25 (`rule 1 = opacity 25, ligand, atoms`), the row's range and the
// slider then; the selection cleared (`pick none` typed), the part set to All and the slider to 50 (`opacity
// 50, all`), whether every opacity row's label then shows its whole text (labels_whole: no ellipsis, its scrollWidth
// within its clientWidth); the first row's range pressed and released, then a drag begun on it dropped on row 2
// (range_drag: the row not draggable while pressed, again once released, the dragstart cancelled, the rows as they
// were); the second row's × (`remove 2`); the first row's range dragged to 30, its label read before
// release (label_live: an input event, no line sent), then released (`rule 1 = opacity 30, ligand, atoms`); Reset
// styles. The rows ([label, on]) after each, and the console log's command lines of the step. It puts back what it changed: the base style (`reset` gives the opening one), no
// selection, the selection field, the console's input and the status line as found.
import type { Vec3 } from "../core/math.ts";
import { selectAtoms } from "../core/select.ts";
import { $, nextFrames } from "../ui/dom.ts";
import { restoreBaseStyle } from "./console.ts";
import type { CheckCtx, CheckReport } from "./context.ts";
import { cameraCopy } from "./motion.ts";
import { openTyped, typeLine } from "./page_state.ts";
import { enterSelection } from "./selections.ts";

/** A row: its label's text, and whether its box is ticked. */
type Row = [string, boolean];

/** A range's bounds and value. */
export interface RangeNow {
  min: number;
  max: number;
  step: number;
  value: number;
}

export interface OpacityPanel {
  /** The slider before any rule: its range, its percent text, the parts and the caption. */
  control: RangeNow & { text: string; parts: string[]; target: string };
  /** The rows after each panel action. */
  rows_first: Row[];
  rows_again: Row[];
  rows_edited: Row[];
  rows_everything: Row[];
  rows_removed: Row[];
  rows_reset: Row[];
  /** The edited row's range, once the row shows its edit. */
  row_range: RangeNow | null;
  /** The slider once the row's range was set: its value, percent text and caption. */
  slider_after_edit: { value: number; text: string; target: string };
  /** With the two opacity rows (rows_everything), whether every opacity row's label shows its whole text. */
  labels_whole: boolean;
  /** Rule 1's label while its range is dragged to 30, before release (the input event); null without its range. */
  label_live: string | null;
  /**
   * Rule 1's range pressed and dragged: its row's draggable while a pointer is down on it and once it is up,
   * whether a dragstart dispatched on the range was cancelled, and whether the rows after it dropped on row 2 are as
   * they were; null without its range.
   */
  range_drag: { draggable_pressed: boolean | null; draggable_released: boolean | null;
    dragstart_cancelled: boolean | null; rows_unchanged: boolean | null };
  /** How much the render of the ligand's atom changed at 40%: the mean of |after − before| over its RGB bytes. */
  ligand_changed: number;
  /** The console log's command lines of the step: their text, and whether marked console-panel. */
  log: { text: string; panel: boolean }[];
}

/** The scene the step drives, and the selection made translucent on it. */
const SCENE = "membrane";
const SELECTION = "ligand";
/** The offscreen render of the ligand framed alone: its side (pixels) and samples. */
const SIDE = 256;
const SAMPLES = 1;
/** The room (Å) around the ligand's atom framed. */
const MARGIN = 1.5;

/** A range's bounds and value. */
function rangeNow(range: HTMLInputElement): RangeNow {
  return { min: Number(range.min), max: Number(range.max), step: Number(range.step), value: Number(range.value) };
}

/** Set a range as a person dragging it would: its value, an input event while it moves, a change event at release. */
async function slide(range: HTMLInputElement, value: number): Promise<void> {
  range.value = String(value);
  range.dispatchEvent(new Event("input", { bubbles: true }));
  range.dispatchEvent(new Event("change", { bubbles: true }));
  await nextFrames(2);
}

/**
 * Whether every opacity row's label (a row with a range) shows its whole text: laid out (some width), not cut with an
 * ellipsis nor held on one line, its content within its box (scrollWidth ≤ clientWidth); false with no such row.
 */
function opacityLabelsWhole(items: HTMLLIElement[]): boolean {
  const labels = items.filter((item) => item.querySelector("input.rule-opacity") !== null)
    .map((item) => item.querySelector<HTMLElement>(".rule-label"));
  return labels.length > 0 && labels.every((label) => {
    if (!label) return false;
    const style = getComputedStyle(label);
    return label.clientWidth > 0 && style.textOverflow !== "ellipsis" && style.whiteSpace !== "nowrap"
      && label.scrollWidth <= label.clientWidth;
  });
}

/** Choose the part the colours and the opacity act on as a person would: its button clicked. */
async function choose(part: string): Promise<void> {
  $(`part-${part}`).click();
  await nextFrames(1);
}

/**
 * Drive the Opacity slider and the opacity rows on the membrane, and record what they did; nothing without the
 * membrane installed (a check on other structures: no key, and the gate's opacity_panel check asks for it).
 */
export async function checkOpacityPanel(ctx: CheckCtx): Promise<void> {
  const { app } = ctx;
  if (!app.scenes.some((s) => s.name === SCENE)) return;
  const status = $("status");
  const statusFound = status.textContent;
  // The membrane is the one object open as the steps before leave it; opened, should it not be.
  if (!app.installed || app.objects.length !== 1 || app.objects[0].name !== SCENE) await openTyped(app, SCENE);
  const scene = app.installed;
  if (!scene) throw new Error(`opacity panel: ${SCENE} is not installed`);
  const consoleLog = $("console-log");
  const consoleInput = $<HTMLInputElement>("console-input");
  const selectInput = $<HTMLInputElement>("select-input");
  const rulesList = $("style-rules");
  const slider = $<HTMLInputElement>("opacity");
  const percent = $("opacity-value");
  const parts = Array.from($("part").querySelectorAll("button"));
  const lit = () => parts.filter((b) => b.classList.contains("on")).map((b) => b.id.slice(5)).join();
  const caption = $("select-target");
  const before = { status: statusFound, style: app.style, field: selectInput.value, input: consoleInput.value,
    part: lit() };
  /** The log's lines before the step: those after are its own. */
  const logged = new Set(Array.from(consoleLog.children));

  const items = () => Array.from(rulesList.querySelectorAll<HTMLLIElement>(":scope > li"));
  const rows = (): Row[] => items().map((item): Row => [
    item.querySelector(".rule-label")?.textContent ?? "",
    item.querySelector<HTMLInputElement>("input.rule-on")?.checked ?? false]);
  /** The row numbered n (from 1). */
  const row = (n: number): HTMLLIElement => {
    const item = items()[n - 1];
    if (!item) throw new Error(`opacity panel: no row ${n} of ${items().length}`);
    return item;
  };

  // The slider as it stands, with no selection (none is left by the steps before).
  if ($("select-result").textContent !== "") await typeLine("pick none");
  const control = { ...rangeNow(slider), text: percent.textContent ?? "",
    parts: parts.map((b) => b.id.slice(5)), target: caption.textContent ?? "" };

  // The ligand's largest atom drawn, framed alone with MARGIN Å around its sphere on a copy of the camera (the planes
  // around it cut what lies in front and behind, the front one through its centre), rendered offscreen at each
  // opacity: the ligand spreads through the membrane, and an atom of it is seen only so.
  const mask = selectAtoms(scene, SELECTION);
  const shot = cameraCopy(app.camera);
  const up = app.renderer.uploaded();
  let atom = -1;
  for (let i = 0; up && i < scene.header.atoms; i++) {
    if (mask[i] && up.atoms[i * 4 + 3] > (atom < 0 ? 0 : up.atoms[atom * 4 + 3])) atom = i;
  }
  const seen = up !== null && atom >= 0;
  if (seen) {
    const side = up.atoms[atom * 4 + 3] + MARGIN;
    const centre = [0, 1, 2].map((k) => up.atoms[atom * 4 + k]);
    shot.frame(centre.map((v) => v - side) as Vec3, centre.map((v) => v + side) as Vec3, 1);
    // The front plane through its centre: whatever is packed in front of it is cut away, its own cut sphere the
    // nearest thing drawn.
    shot.front = 0;
  }
  const look = app.looks[app.lookName];
  const render = async () => {
    await app.renderer.device.queue.onSubmittedWorkDone();
    return app.renderer.renderPixels(shot, look, SIDE, SIDE, SAMPLES, { marks: false });
  };

  // The rules' rows are measured as they show: their section, which starts folded, open.
  const folded = $("style-rules-body").hidden;
  if (folded) $("rules-fold").click();
  await enterSelection(SELECTION);
  selectInput.blur();
  ctx.step(`select ${SELECTION}`);
  const opaque = seen ? await render() : null;
  await choose("atoms");
  await slide(slider, 40);
  ctx.step("opacity slider 40, atoms, on the selection");
  const rowsFirst = rows();
  await nextFrames(2);
  const translucent = seen ? await render() : null;
  let changed = 0;
  if (opaque && translucent) {
    let sum = 0;
    for (let i = 0; i < opaque.length; i += 4) {
      for (let k = 0; k < 3; k++) sum += Math.abs(translucent[i + k] - opaque[i + k]);
    }
    changed = sum / ((opaque.length / 4) * 3);
  }

  await slide(slider, 60);
  ctx.step("opacity slider 60, atoms, on the selection");
  const rowsAgain = rows();

  const rowRange = row(1).querySelector<HTMLInputElement>("input.rule-opacity");
  if (rowRange) {
    await slide(rowRange, 25);
    ctx.step("rule 1's opacity 25");
  }
  const rowsEdited = rows();
  const edited = row(1).querySelector<HTMLInputElement>("input.rule-opacity");
  const sliderAfterEdit = { value: Number(slider.value), text: percent.textContent ?? "",
    target: caption.textContent ?? "" };

  await typeLine("pick none");
  ctx.step("type pick none");
  await choose("all");
  await slide(slider, 50);
  ctx.step("opacity slider 50, all, on everything");
  const rowsEverything = rows();
  const labelsWhole = opacityLabelsWhole(items());

  // Rule 1's range pressed and released, then a drag begun on it dropped on row 2: the row is not
  // draggable while pressed, is again once released, the dragstart is cancelled and the rows stay as they were.
  const rangeDrag = { draggable_pressed: null as boolean | null, draggable_released: null as boolean | null,
    dragstart_cancelled: null as boolean | null, rows_unchanged: null as boolean | null };
  const pressed = row(1).querySelector<HTMLInputElement>("input.rule-opacity");
  if (pressed) {
    const item = row(1);
    const pointer = (type: string) =>
      pressed.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 1, isPrimary: true }));
    pointer("pointerdown");
    rangeDrag.draggable_pressed = item.draggable;
    pointer("pointerup");
    rangeDrag.draggable_released = item.draggable;
    const dataTransfer = new DataTransfer();
    const drag = (target: Element, type: string) => {
      const event = new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer });
      target.dispatchEvent(event);
      return event;
    };
    const onto = row(2);
    rangeDrag.dragstart_cancelled = drag(pressed, "dragstart").defaultPrevented;
    drag(onto, "dragover");
    drag(onto, "drop");
    drag(pressed, "dragend");
    await nextFrames(2);
    rangeDrag.rows_unchanged = JSON.stringify(rows()) === JSON.stringify(rowsEverything);
    ctx.step("rule 1's range pressed, released, and dragged onto row 2: the row stays");
  }

  row(2).querySelector<HTMLButtonElement>("button.remove-rule")?.click();
  await nextFrames(2);
  ctx.step("click rule 2's ×");
  const rowsRemoved = rows();

  // Rule 1's range dragged to 30: its label read while it moves (the input event: no line sent), then released.
  let labelLive: string | null = null;
  const dragged = row(1).querySelector<HTMLInputElement>("input.rule-opacity");
  if (dragged) {
    dragged.value = "30";
    dragged.dispatchEvent(new Event("input", { bubbles: true }));
    await nextFrames(1);
    labelLive = row(1).querySelector(".rule-label")?.textContent ?? null;
    dragged.dispatchEvent(new Event("change", { bubbles: true }));
    await nextFrames(2);
    ctx.step("rule 1's range dragged to 30, released");
  }

  $("style-reset").click();
  await nextFrames(2);
  ctx.step("click Reset styles");
  const rowsReset = rows();

  const log = Array.from(consoleLog.querySelectorAll<HTMLElement>(".console-command"))
    .filter((line) => !logged.has(line))
    .map((line) => ({ text: line.textContent ?? "", panel: line.classList.contains("console-panel") }));

  // What it changed put back: the base style (Reset gives the opening one), the part, no selection, the field,
  // the console's input and the status line.
  if (folded) $("rules-fold").click();
  await restoreBaseStyle(app, before.style);
  if ($("select-result").textContent !== "") await typeLine("pick none");
  if (lit() !== before.part) await choose(before.part);
  selectInput.value = before.field;
  consoleInput.value = before.input;
  consoleInput.blur();
  status.textContent = before.status;
  await nextFrames(4);

  const report: OpacityPanel = { control, rows_first: rowsFirst, rows_again: rowsAgain, rows_edited: rowsEdited,
    rows_everything: rowsEverything, rows_removed: rowsRemoved, rows_reset: rowsReset,
    row_range: edited ? rangeNow(edited) : null, slider_after_edit: sliderAfterEdit, labels_whole: labelsWhole,
    label_live: labelLive, range_drag: rangeDrag, ligand_changed: changed, log };
  // The report's keys are typed in context.ts; this step's key is added to it here.
  (ctx.report as CheckReport & { opacity_panel?: OpacityPanel }).opacity_panel = report;
}
